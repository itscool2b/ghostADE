//! Notifications for the remote page, sealed on this computer for one browser.
//!
//! A browser that turned notifications on gave this computer three things (the Push API's
//! `PushSubscription`): its address at its maker's push service, a public key, and a secret it
//! shares with nobody else. What a notification says is sealed for that key as RFC 8291 has it: a
//! key pair made for the one message agrees with the browser's (ECDH over P-256), the shared
//! secret is mixed in, and the words go into a single AES-128-GCM record (RFC 8188). The relay
//! signs the message for the push service and passes it on; neither can read it.
//!
//! Every message is filled to one length, so its size does not tell a question from an answer.
//!
//! [`crate::push`] words and limits what is sent, as for Ghost for iPhone, and `host/notify.rs`
//! decides who hears what. See docs/remote-sessions.md ("Notifications in the browser").

use std::sync::LazyLock;

use aes_gcm::{
    Aes128Gcm, Nonce,
    aead::{Aead, KeyInit},
    aes::cipher::typenum::U12,
};
use hkdf::Hkdf;
use p256::{PublicKey, SecretKey, elliptic_curve::sec1::ToSec1Point};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use zeroize::Zeroizing;

use crate::{
    crypto::{self, CryptoError},
    push::MAX_PAYLOAD,
};

/// The longest address a browser may give, in characters.
pub const MAX_ENDPOINT: usize = 1_024;
/// A P-256 point as the browser writes its key: `04`, x and y.
const POINT_BYTES: usize = 65;
/// The secret a browser shares with this computer.
const AUTH_BYTES: usize = 16;
const SALT_BYTES: usize = 16;
/// What comes before the sealed record: the salt, the record's size, and the sender's key after
/// its length.
const HEADER_BYTES: usize = SALT_BYTES + 4 + 1 + POINT_BYTES;
/// The record's size, as its header states it: more than any message here takes.
const RECORD: u32 = 4_096;
/// What ends the words in the last (here the only) record, before the filling.
const LAST: u8 = 2;

/// The hosts of the browsers' push services, from the relay's own list
/// (`apps/relay/src/push-services.json`): an exact name, or `*.` and everything under one.
static SERVICES: LazyLock<Vec<String>> = LazyLock::new(|| {
    #[derive(Deserialize)]
    struct Service {
        host: String,
    }
    serde_json::from_str::<Vec<Service>>(include_str!("../../../apps/relay/src/push-services.json"))
        .map(|services| services.into_iter().map(|service| service.host).collect())
        .unwrap_or_default()
});

/// Where a browser is told things and what they are sealed with, as its
/// `PushSubscription.toJSON()` gives them.
#[derive(Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Subscription {
    /// Its address at its maker's push service. Whoever holds it and the relay's signature may
    /// send there, so it is treated as a secret: never logged.
    pub endpoint: String,
    /// Its public key: a P-256 point, base64url.
    pub p256dh: String,
    /// The secret it shares with this computer: 16 bytes, base64url.
    pub auth: String,
}

impl std::fmt::Debug for Subscription {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Subscription").finish_non_exhaustive()
    }
}

/// Why a browser's address is not kept.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Unusable {
    /// Not an address at a push service this Ghost and its relay know.
    Service,
    /// Its key or its secret is not one.
    Key,
}

impl Subscription {
    /// Whether this computer can send there: an address at a known push service over HTTPS, and a
    /// key and a secret of the right kind. The relay checks the address again.
    pub fn check(&self) -> Result<(), Unusable> {
        if !endpoint_ok(&self.endpoint) {
            return Err(Unusable::Service);
        }
        if point(&self.p256dh).is_none() || crypto::decode::<AUTH_BYTES>(&self.auth).is_none() {
            return Err(Unusable::Key);
        }
        Ok(())
    }
}

/// Whether `endpoint` is an address at one of the browsers' push services: HTTPS on its own port,
/// no sign-in in it, written as a browser writes it.
pub fn endpoint_ok(endpoint: &str) -> bool {
    if endpoint.len() > MAX_ENDPOINT || !endpoint.bytes().all(|byte| byte.is_ascii_graphic()) {
        return false;
    }
    url::Url::parse(endpoint).is_ok_and(|url| {
        url.scheme() == "https"
            && url.port().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.fragment().is_none()
            && url.as_str() == endpoint
            && url.host_str().is_some_and(is_service)
    })
}

fn is_service(host: &str) -> bool {
    SERVICES
        .iter()
        .any(|service| match service.strip_prefix('*') {
            // `.push.apple.com`, with a name before it.
            Some(under) => host.len() > under.len() && host.ends_with(under),
            None => host == service,
        })
}

/// A public key as browsers and the relay write them: an uncompressed P-256 point, base64url.
/// `None` for anything else, and for a point that is not on the curve.
fn point(text: &str) -> Option<PublicKey> {
    PublicKey::from_sec1_bytes(&crypto::decode::<POINT_BYTES>(text)?).ok()
}

/// Whether `text` is a public key ([`Subscription::p256dh`], or the relay's own).
pub fn key_ok(text: &str) -> bool {
    point(text).is_some()
}

/// Seals `words`, at most [`MAX_PAYLOAD`] bytes, for the browser `to`: the whole body of the push
/// message, under a key pair and a salt made for it alone.
pub fn seal(to: &Subscription, words: &[u8]) -> Result<Vec<u8>, CryptoError> {
    let salt = crypto::random::<SALT_BYTES>()?;
    seal_with(to, &one_time()?, &salt, words, MAX_PAYLOAD)
}

/// A key pair for one message.
fn one_time() -> Result<SecretKey, CryptoError> {
    // Nearly any 32 bytes are a P-256 key: of about four billion, one is not.
    for _ in 0..4 {
        let bytes = Zeroizing::new(crypto::random::<32>()?);
        if let Ok(secret) = SecretKey::from_slice(bytes.as_ref()) {
            return Ok(secret);
        }
    }
    Err(CryptoError::Random)
}

/// [`seal`] with a given key pair and salt, and `room` for the words to be filled to: for the
/// RFC's own example. Neither is ever used twice.
fn seal_with(
    to: &Subscription,
    secret: &SecretKey,
    salt: &[u8; SALT_BYTES],
    words: &[u8],
    room: usize,
) -> Result<Vec<u8>, CryptoError> {
    if words.len() > room {
        return Err(CryptoError::Seal);
    }
    let browser = point(&to.p256dh).ok_or(CryptoError::Seal)?;
    let auth = Zeroizing::new(crypto::decode::<AUTH_BYTES>(&to.auth).ok_or(CryptoError::Seal)?);
    let own = secret.public_key();
    let (cipher, nonce) = record_key(
        secret.diffie_hellman(&browser).raw_secret_bytes(),
        &auth,
        &browser,
        &own,
        salt,
    )?;
    let mut record = Zeroizing::new(Vec::with_capacity(room + 1));
    record.extend_from_slice(words);
    record.push(LAST);
    record.resize(room + 1, 0);
    let sealed = cipher
        .encrypt(&nonce, record.as_slice())
        .map_err(|_| CryptoError::Seal)?;
    // The header: the salt, the record's size, and this message's public key as its key id.
    let own = own.to_sec1_point(false);
    let mut body = Vec::with_capacity(HEADER_BYTES + sealed.len());
    body.extend_from_slice(salt);
    body.extend_from_slice(&RECORD.to_be_bytes());
    body.push(POINT_BYTES as u8);
    body.extend_from_slice(own.as_bytes());
    body.extend_from_slice(&sealed);
    Ok(body)
}

/// What the one record is sealed with: RFC 8291, 3.4, then RFC 8188, 2.2 and 2.3. `agreed` is
/// what the two key pairs agree on, the same from either side.
fn record_key(
    agreed: &[u8],
    auth: &[u8; AUTH_BYTES],
    browser: &PublicKey,
    sender: &PublicKey,
    salt: &[u8; SALT_BYTES],
) -> Result<(Aes128Gcm, Nonce<U12>), CryptoError> {
    let mut info = b"WebPush: info\0".to_vec();
    info.extend_from_slice(browser.to_sec1_point(false).as_bytes());
    info.extend_from_slice(sender.to_sec1_point(false).as_bytes());
    let mut keying = Zeroizing::new([0_u8; 32]);
    Hkdf::<Sha256>::new(Some(auth), agreed)
        .expand(&info, keying.as_mut())
        .map_err(|_| CryptoError::Seal)?;
    let keys = Hkdf::<Sha256>::new(Some(salt), keying.as_ref());
    let mut key = Zeroizing::new([0_u8; 16]);
    let mut nonce = [0_u8; 12];
    keys.expand(b"Content-Encoding: aes128gcm\0", key.as_mut())
        .and_then(|()| keys.expand(b"Content-Encoding: nonce\0", &mut nonce))
        .map_err(|_| CryptoError::Seal)?;
    let cipher = Aes128Gcm::new_from_slice(key.as_ref()).map_err(|_| CryptoError::Seal)?;
    Ok((cipher, nonce.into()))
}

/// Opens a push message as the browser does, with the private half of its key (`secret`) and the
/// secret it shares (`auth`): the words, without the filling. Anything not sealed for it, or
/// changed on the way, does not open.
pub fn open(secret: &[u8; 32], auth: &str, body: &[u8]) -> Result<Vec<u8>, CryptoError> {
    fn read(secret: &[u8; 32], auth: &str, body: &[u8]) -> Option<Vec<u8>> {
        let (header, sealed) = body.split_at_checked(HEADER_BYTES)?;
        let secret = SecretKey::from_slice(secret).ok()?;
        let auth = Zeroizing::new(crypto::decode::<AUTH_BYTES>(auth)?);
        let salt: &[u8; SALT_BYTES] = header.first_chunk()?;
        let sender = PublicKey::from_sec1_bytes(&header[HEADER_BYTES - POINT_BYTES..]).ok()?;
        let (cipher, nonce) = record_key(
            secret.diffie_hellman(&sender).raw_secret_bytes(),
            &auth,
            &secret.public_key(),
            &sender,
            salt,
        )
        .ok()?;
        let mut words = cipher.decrypt(&nonce, sealed).ok()?;
        words.truncate(words.iter().rposition(|byte| *byte != 0)?);
        Some(words)
    }
    read(secret, auth, body).ok_or(CryptoError::Open)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// RFC 8291, section 5 and appendix A: the browser's keys, the key pair and the salt it was
    /// sealed with, and the body it came to.
    const WORDS: &[u8] = b"When I grow up, I want to be a watermelon";
    const BROWSER_SECRET: &str = "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94";
    const BROWSER_KEY: &str =
        "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4";
    const AUTH: &str = "BTBZMqHH6r4Tts7J_aSIgg";
    const SENDER_SECRET: &str = "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw";
    const SALT: &str = "DGv6ra1nlYgDCS1FRnbzlw";
    const BODY: &str = "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN";

    fn browser() -> Subscription {
        Subscription {
            endpoint: "https://fcm.googleapis.com/fcm/send/abc:DEF_0-9".into(),
            p256dh: BROWSER_KEY.into(),
            auth: AUTH.into(),
        }
    }

    #[test]
    fn seals_the_example_of_rfc_8291_as_the_rfc_does() {
        let secret = SecretKey::from_slice(&crypto::decode::<32>(SENDER_SECRET).expect("secret"))
            .expect("key");
        let salt = crypto::decode(SALT).expect("salt");
        // Its example is not filled.
        let body = seal_with(&browser(), &secret, &salt, WORDS, WORDS.len()).expect("seal");
        assert_eq!(crypto::encode(&body), BODY);
        assert_eq!(
            open(
                &crypto::decode(BROWSER_SECRET).expect("secret"),
                AUTH,
                &body
            )
            .expect("open"),
            WORDS
        );
    }

    #[test]
    fn only_the_browser_opens_it_and_its_length_says_nothing() {
        let own = crypto::decode(BROWSER_SECRET).expect("secret");
        let short = seal(&browser(), b"{}").expect("seal");
        let long = seal(&browser(), &[b'a'; MAX_PAYLOAD]).expect("seal");
        assert_eq!(open(&own, AUTH, &short).expect("open"), b"{}");
        assert_eq!(open(&own, AUTH, &long).expect("open"), [b'a'; MAX_PAYLOAD]);
        assert_eq!(short.len(), long.len(), "filled to one length");
        assert!(short.len() <= 4_096, "what a push service takes at most");
        assert_eq!(
            seal(&browser(), &[b'a'; MAX_PAYLOAD + 1]),
            Err(CryptoError::Seal)
        );
        // A key pair and a salt of its own each time.
        let again = seal(&browser(), b"{}").expect("seal");
        assert_ne!(short[..SALT_BYTES], again[..SALT_BYTES]);
        assert_ne!(short[21..HEADER_BYTES], again[21..HEADER_BYTES]);
        // Neither the push service's address nor the browser's public key opens it: it takes the
        // key's private half and the secret.
        let other = crypto::decode(SENDER_SECRET).expect("secret");
        assert_eq!(open(&other, AUTH, &short), Err(CryptoError::Open));
        assert_eq!(open(&own, SALT, &short), Err(CryptoError::Open));
        for at in [0, 30, HEADER_BYTES, short.len() - 1] {
            let mut changed = short.clone();
            changed[at] ^= 1;
            assert_eq!(open(&own, AUTH, &changed), Err(CryptoError::Open), "{at}");
        }
        assert_eq!(open(&own, AUTH, b""), Err(CryptoError::Open));
    }

    #[test]
    fn a_browser_gives_a_known_service_and_real_keys() {
        assert_eq!(browser().check(), Ok(()));
        // The addresses the relay's own tests check: both take the same ones.
        let addresses: serde_json::Value = serde_json::from_str(include_str!(
            "../../../apps/relay/tests/push-addresses.json"
        ))
        .expect("addresses");
        for (list, taken) in [("good", Ok(())), ("bad", Err(Unusable::Service))] {
            let list = addresses[list].as_array().expect("a list");
            assert!(list.len() > 4);
            for endpoint in list {
                let mut subscription = browser();
                subscription.endpoint = endpoint.as_str().expect("an address").into();
                assert_eq!(subscription.check(), taken, "{endpoint}");
            }
        }
        let mut long = browser();
        long.endpoint.push_str(&"a".repeat(MAX_ENDPOINT));
        assert_eq!(long.check(), Err(Unusable::Service));

        // A key that is a point on the curve, written whole, and a secret of sixteen bytes.
        let mut off = crypto::decode::<POINT_BYTES>(BROWSER_KEY).expect("key");
        off[POINT_BYTES - 1] ^= 1;
        let mut compressed = crypto::decode::<POINT_BYTES>(BROWSER_KEY).expect("key");
        compressed[0] = 2;
        for bad in [
            String::new(),
            crypto::encode(&off),
            crypto::encode(&compressed),
            crypto::encode(&[0; POINT_BYTES]),
            crypto::encode(&crypto::decode::<POINT_BYTES>(BROWSER_KEY).expect("key")[1..]),
            format!("{BROWSER_KEY}="),
        ] {
            let mut subscription = browser();
            subscription.p256dh.clone_from(&bad);
            assert_eq!(subscription.check(), Err(Unusable::Key), "{bad}");
            assert_eq!(seal(&subscription, b"{}"), Err(CryptoError::Seal), "{bad}");
        }
        for bad in ["", "BTBZMqHH6r4Tts7J_aSI", "BTBZMqHH6r4Tts7J_aSIggAA"] {
            let mut subscription = browser();
            subscription.auth = bad.into();
            assert_eq!(subscription.check(), Err(Unusable::Key), "{bad}");
            assert_eq!(seal(&subscription, b"{}"), Err(CryptoError::Seal), "{bad}");
        }
        assert!(key_ok(BROWSER_KEY) && !key_ok(AUTH));
    }

    #[test]
    fn an_address_and_its_secrets_are_not_printed() {
        let said = format!("{:?}", browser());
        for secret in ["fcm", "abc:DEF", &BROWSER_KEY[..8], &AUTH[..8]] {
            assert!(!said.contains(secret), "{said}");
        }
    }
}
