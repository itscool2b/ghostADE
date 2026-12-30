//! How the two ends of the door show each other that they read `door.json`, without sending what
//! they read.
//!
//! The door proves itself first ([`door_proof`]): whatever else might hold the port while Ghost is
//! closed cannot, so a link's token never reaches it. A caller proves itself where it brings no
//! link ([`asker_proof`]): opening the window on a folder needs none, and still only a program of
//! the person's own account may ask for it.

use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use hkdf::Hkdf;
use sha2::Sha256;

/// The bytes of a challenge, from either end.
pub const CHALLENGE_BYTES: usize = 16;
/// The bytes of the key in `door.json`.
pub const KEY_BYTES: usize = 32;

/// What stands before the door's challenge when a caller answers it. The door answers any
/// challenge of [`CHALLENGE_BYTES`] bytes, so without this whoever cannot read the key could have
/// the door itself make the answer it is owed.
const ASKER: &[u8] = b"ghost door: the one who asks";

/// `N` bytes from the system's random source, or nothing when it has none.
pub fn random<const N: usize>() -> Option<[u8; N]> {
    let mut bytes = [0u8; N];
    getrandom::fill(&mut bytes).ok()?;
    Some(bytes)
}

/// Unpadded base64url, the encoding of every id, key and proof on the wire.
pub fn encode(bytes: &[u8]) -> String {
    URL_SAFE_NO_PAD.encode(bytes)
}

/// Exactly `N` bytes of canonical unpadded base64url, or nothing.
pub fn decode<const N: usize>(text: &str) -> Option<[u8; N]> {
    // Bound the input before decoding: four characters carry three bytes.
    if text.len() != (N * 4).div_ceil(3) {
        return None;
    }
    let bytes = URL_SAFE_NO_PAD.decode(text).ok()?;
    (encode(&bytes) == text).then_some(())?;
    bytes.try_into().ok()
}

/// A picture's bytes, as an answer carries them: ordinary base64.
pub fn decode_picture(text: &str) -> Option<Vec<u8>> {
    base64::engine::general_purpose::STANDARD.decode(text).ok()
}

/// Whether two texts are equal, without stopping at the first difference.
pub fn same(a: &str, b: &str) -> bool {
    use subtle::ConstantTimeEq;
    a.len() == b.len() && bool::from(a.as_bytes().ct_eq(b.as_bytes()))
}

/// The door's proof that it holds this run's key (`door.json`): HMAC-SHA256 under the
/// challenge, of the key (HKDF's extract step), in base64url. Whoever answers a challenge with
/// it read the key, which only Ghost and its person's account can.
pub fn door_proof(key: &[u8], challenge: &[u8]) -> String {
    let (proof, _) = Hkdf::<Sha256>::extract(Some(challenge), key);
    encode(&proof)
}

/// Whether `proof` answers `challenge` under `key`, compared in constant time.
pub fn door_proven(key: &[u8], challenge: &[u8], proof: &str) -> bool {
    same(&door_proof(key, challenge), proof)
}

/// A caller's proof that it read the key too, for the door's own `challenge`.
pub fn asker_proof(key: &[u8], challenge: &[u8]) -> String {
    door_proof(key, &[ASKER, challenge].concat())
}

/// Whether `proof` is the answer of a caller that read the key.
pub fn asker_proven(key: &[u8], challenge: &[u8], proof: &str) -> bool {
    same(&asker_proof(key, challenge), proof)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_of_exactly_the_right_bytes_is_read_and_nothing_else() {
        let bytes: [u8; 16] = random().expect("random");
        assert_eq!(decode::<16>(&encode(&bytes)), Some(bytes));
        assert_eq!(decode::<32>(&encode(&bytes)), None, "too short");
        assert_eq!(decode::<16>(&format!("{}=", encode(&bytes))), None);
        // The last character of 16 bytes carries four bits nothing reads: only their one spelling.
        assert_eq!(decode::<16>("AAAAAAAAAAAAAAAAAAAAAB"), None);
        assert_eq!(decode::<16>("AAAAAAAAAAAAAAAAAAAAAA"), Some([0; 16]));
    }

    #[test]
    fn each_end_proves_it_read_the_key_and_neither_can_borrow_the_others_answer() {
        let key = [7u8; KEY_BYTES];
        let challenge = [3u8; CHALLENGE_BYTES];
        let door = door_proof(&key, &challenge);
        assert!(door_proven(&key, &challenge, &door));
        assert!(!door_proven(&[8u8; KEY_BYTES], &challenge, &door));
        assert!(!door_proven(&key, &[4u8; CHALLENGE_BYTES], &door));
        assert!(!door_proven(&key, &challenge, ""));

        let asker = asker_proof(&key, &challenge);
        assert!(asker_proven(&key, &challenge, &asker));
        assert!(!asker_proven(&[8u8; KEY_BYTES], &challenge, &asker));
        // The door answers whoever sends it a challenge. That answer is not the one it asks for.
        assert!(!asker_proven(&key, &challenge, &door));
        assert!(!door_proven(&key, &challenge, &asker));
    }
}
