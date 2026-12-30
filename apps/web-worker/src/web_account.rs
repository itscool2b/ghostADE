//! `/api/account/v1/*` on the platform: the accounts of `account` and the Stripe calls of
//! `billing`, kept in the site's database (site.sql). Off unless the Worker's `ACCOUNTS`
//! variable is `on`, so the site answers 404 here until the owner turns accounts on.
//!
//! Secrets, each set per Worker with `wrangler secret put` and never in the repository:
//! `ACCOUNT_PEPPER` (codes are kept under it), `PLAN_SIGNING_KEY` (entitlements are signed with
//! it), `MAIL_KEY` (the mail service), `STRIPE_KEY` (a restricted key) and
//! `STRIPE_WEBHOOK_SECRET`. Variables: `ACCOUNTS`, `PLAN_ENV`, `MAIL_FROM`.

use serde::Deserialize;
use serde_json::{Value, json};
use worker::js_sys::{self, Array, Function, Object, Promise, Reflect, Uint8Array};
use worker::wasm_bindgen::{JsCast, JsValue};
use worker::wasm_bindgen_futures::JsFuture;
use worker::*;

use crate::account::{self, Billing, Claims, CodeFor};
use crate::admin;
use crate::billing::{self, Pages};

/// The largest request body the app sends here.
const MAX_REQUEST: usize = 4 * 1024;

fn now() -> i64 {
    (Date::now().as_millis() / 1000) as i64
}

fn int(value: i64) -> JsValue {
    JsValue::from_f64(value as f64)
}

fn text(value: &str) -> JsValue {
    JsValue::from_str(value)
}

fn opt_int(value: Option<i64>) -> JsValue {
    value.map_or(JsValue::NULL, int)
}

fn answer(status: u16, value: &Value, common: &[(&str, &str)]) -> Result<Response> {
    let headers = Headers::new();
    for (name, value) in common {
        headers.set(name, value)?;
    }
    headers.set("content-type", "application/json; charset=utf-8")?;
    headers.set("cache-control", "no-store")?;
    headers.set("x-robots-tag", "noindex, nofollow")?;
    Ok(Response::ok(value.to_string())?
        .with_status(status)
        .with_headers(headers))
}

fn refusal(status: u16, message: &str, common: &[(&str, &str)]) -> Result<Response> {
    answer(status, &json!({ "error": message }), common)
}

fn random<const N: usize>() -> Result<[u8; N]> {
    let crypto = Reflect::get(&js_sys::global(), &text("crypto"))?;
    let fill: Function = Reflect::get(&crypto, &text("getRandomValues"))?.dyn_into()?;
    let array = Uint8Array::new_with_length(N as u32);
    fill.call1(&crypto, &array)?;
    let mut out = [0u8; N];
    array.copy_to(&mut out);
    Ok(out)
}

/// An Ed25519 signature made by the platform (WebCrypto) with the Worker's private key.
async fn sign(pkcs8: &[u8], data: &[u8]) -> Result<Vec<u8>> {
    let crypto = Reflect::get(&js_sys::global(), &text("crypto"))?;
    let subtle = Reflect::get(&crypto, &text("subtle"))?;
    let algorithm = Object::new();
    Reflect::set(&algorithm, &text("name"), &text("Ed25519"))?;
    let import: Function = Reflect::get(&subtle, &text("importKey"))?.dyn_into()?;
    let arguments = Array::new();
    arguments.push(&text("pkcs8"));
    arguments.push(&Uint8Array::from(pkcs8));
    arguments.push(&algorithm);
    arguments.push(&JsValue::FALSE);
    arguments.push(&Array::of1(&text("sign")));
    let key: Promise = import.apply(&subtle, &arguments)?.dyn_into()?;
    let key = JsFuture::from(key).await?;
    let signer: Function = Reflect::get(&subtle, &text("sign"))?.dyn_into()?;
    let signature: Promise = signer
        .call3(&subtle, &text("Ed25519"), &key, &Uint8Array::from(data))?
        .dyn_into()?;
    let signature = JsFuture::from(signature).await?;
    Ok(Uint8Array::new(&signature).to_vec())
}

#[derive(Deserialize)]
struct AccountRow {
    id: String,
    email: String,
    stripe_customer: Option<String>,
    /// The plan the account's last entitlement said.
    plan: String,
    status: String,
    billing_interval: Option<String>,
    period_end: Option<f64>,
    cancel_at: Option<f64>,
    past_due_since: Option<f64>,
    ver: f64,
    synced_at: Option<f64>,
}

impl AccountRow {
    fn billing(&self) -> Billing {
        Billing {
            status: self.status.clone(),
            period_end: self.period_end.map(|value| value as i64),
            cancel_at: self.cancel_at.map(|value| value as i64),
            past_due_since: self.past_due_since.map(|value| value as i64),
        }
    }
}

/// A computer of an account, as far as the count needs it.
#[derive(Deserialize)]
struct ComputerRow {
    rid: String,
    last_seen: f64,
}

const ACCOUNT_COLUMNS: &str = "id, email, stripe_customer, plan, status, billing_interval, \
     period_end, cancel_at, past_due_since, ver, synced_at";

struct Accounts<'a> {
    db: D1Database,
    env: &'a Env,
    common: &'a [(&'a str, &'a str)],
    site: &'static str,
    now: i64,
}

/// What Stripe answered: the status and the body as JSON.
struct Answered {
    status: u16,
    body: Value,
}

/// Whether this Worker has accounts at all: its `ACCOUNTS` variable is `on`. Everything about
/// them, the calls here and the Ghost Plus pages, answers 404 where it is not.
pub fn on(env: &Env) -> bool {
    env.var("ACCOUNTS")
        .is_ok_and(|value| value.to_string() == "on")
}

/// `/api/account/v1/*`. Answers only at the site and its preview, only with accounts turned on.
pub async fn account(
    mut request: Request,
    env: &Env,
    host: &str,
    path: &str,
    common: &[(&str, &str)],
) -> Result<Response> {
    let Some(site) = admin::site(host) else {
        return refusal(404, "Not found", common);
    };
    let (true, Ok(db)) = (on(env), env.d1("SITE")) else {
        return refusal(404, "Not found", common);
    };
    let accounts = Accounts {
        db,
        env,
        common,
        site,
        now: now(),
    };
    let Some(action) = path.strip_prefix("/api/account/v1/") else {
        return refusal(404, "Not found", common);
    };
    let method = request.method();
    if action == "webhook/stripe" {
        if method != Method::Post {
            return refusal(405, "Not allowed", common);
        }
        return accounts.webhook(&mut request).await;
    }
    // The app is the only caller. A browser's request carries an Origin, and gets nothing.
    if request.headers().get("Origin")?.is_some() {
        return refusal(403, "This is for the Ghost app, not for a page.", common);
    }
    if limited(env, &request).await {
        return refusal(
            429,
            "Too many requests from here. Wait a minute, then try again.",
            common,
        );
    }
    let bearer = request.headers().get("Authorization")?;
    if method == Method::Get {
        return match action {
            "me" => match accounts.session(bearer.as_deref()).await? {
                Some(row) => accounts.me(&row).await,
                None => refusal(401, "Sign in first.", common),
            },
            _ => refusal(404, "Not found", common),
        };
    }
    if method != Method::Post {
        return refusal(405, "Not allowed", common);
    }
    let content_type = request.headers().get("Content-Type")?.unwrap_or_default();
    if !content_type.starts_with("application/json") {
        return refusal(415, "Send JSON.", common);
    }
    let body = request.text().await?;
    if body.len() > MAX_REQUEST {
        return refusal(413, "That is more than the app sends.", common);
    }
    let Ok(body) = serde_json::from_str::<Value>(&body) else {
        return refusal(400, "That request could not be read.", common);
    };
    match action {
        "start" => return accounts.start(&body).await,
        "verify" => return accounts.verify(&body).await,
        "who" => return accounts.who(&body).await,
        _ => {}
    }
    let Some(row) = accounts.session(bearer.as_deref()).await? else {
        return refusal(401, "Sign in first.", common);
    };
    match action {
        "entitlement" => accounts.entitlement(row, &body).await,
        "forget" => accounts.forget(&row, &body).await,
        "checkout" => accounts.checkout(row, &body).await,
        "portal" => accounts.portal(&row).await,
        "signout" => accounts.sign_out(&row, bearer.as_deref(), &body).await,
        "delete" => accounts.delete(&row, &body).await,
        _ => refusal(404, "Not found", common),
    }
}

/// Whether this address has made more account requests this minute than it may
/// (`ACCOUNT_LIMIT`, counted by Cloudflare; the site keeps no address).
///
/// What comes from the Internet always says its address in `CF-Connecting-IP`, which Cloudflare
/// writes. The relay, which asks through a binding for the person on its page, says it in
/// `Ghost-From` too: read only where the other is not there, so nobody outside can choose theirs.
async fn limited(env: &Env, request: &Request) -> bool {
    let Ok(limiter) = env.rate_limiter("ACCOUNT_LIMIT") else {
        return false;
    };
    let headers = request.headers();
    let address = ["CF-Connecting-IP", "Ghost-From"]
        .iter()
        .find_map(|name| headers.get(name).ok().flatten())
        .unwrap_or_else(|| "unknown".into());
    limiter
        .limit(format!("account:{address}"))
        .await
        .is_ok_and(|outcome| !outcome.success)
}

fn field<'a>(body: &'a Value, key: &str) -> Option<&'a str> {
    body.get(key).and_then(Value::as_str)
}

/// What a wrong code is answered with, wherever one is typed.
const WRONG_CODE: &str = "That code is not right, or it has run out. Ask for a new one.";

/// The email a code goes out in: its subject, with the code in it so it can be read from a
/// notification, and its text, which says what the code does.
fn letter(purpose: CodeFor, code: &str) -> (String, String) {
    let minutes = account::CODE_SECONDS / 60;
    match purpose {
        CodeFor::Account => (
            format!("{code} is your Ghost code"),
            format!(
                "Your Ghost code is {code}\n\nType it into Ghost to sign in. It works for {minutes} minutes.\n\nIf you did not ask for it, you can ignore this email: nobody can sign in without the code.\n"
            ),
        ),
        CodeFor::Bot => (
            format!("{code} is your code to link a bot to Ghost"),
            format!(
                "Your code to link a bot to Ghost is {code}\n\nType it into the page your bot opened. It works for {minutes} minutes. Ghost on your computer then asks you, and nothing is linked before you approve it there.\n\nIf you did not ask for it, somebody may want their bot linked to your computer. Ignore this email, tell nobody the code, and approve nothing in Ghost that you did not start.\n"
            ),
        ),
    }
}

impl Accounts<'_> {
    fn ok(&self, value: &Value) -> Result<Response> {
        answer(200, value, self.common)
    }

    fn refuse(&self, status: u16, message: &str) -> Result<Response> {
        refusal(status, message, self.common)
    }

    /// The `PAYWALL_FROM` variable, a date (`2027-02-01` or a full time), in seconds. Unset or
    /// unreadable is no paywall: nothing unknown takes connections away.
    fn paywall_from(&self) -> Option<i64> {
        let text = self.env.var("PAYWALL_FROM").ok()?.to_string();
        let millis = js_sys::Date::parse(text.trim());
        millis.is_finite().then_some((millis / 1000.0) as i64)
    }

    fn secret(&self, name: &str) -> Option<String> {
        self.env
            .secret(name)
            .ok()
            .map(|secret| secret.to_string())
            .filter(|secret| !secret.is_empty())
    }

    fn pages(&self) -> Pages {
        billing::pages(self.site)
    }

    // ------------------------------------------------------------------------------ signing in

    /// Sends a code to an address. Every address gets one, with or without an account. It is for
    /// signing in, or with `for: "bot"` for `who` alone.
    async fn start(&self, body: &Value) -> Result<Response> {
        let Some(email) = field(body, "email").and_then(account::email) else {
            return self.refuse(400, "That does not look like an email address.");
        };
        let purpose = match body.get("for").map(Value::as_str) {
            None => CodeFor::Account,
            Some(Some("bot")) => CodeFor::Bot,
            Some(_) => return self.refuse(400, "That request could not be read."),
        };
        let (Some(pepper), Some(mail_key)) =
            (self.secret("ACCOUNT_PEPPER"), self.secret("MAIL_KEY"))
        else {
            return self.refuse(503, "Signing in is not set up on this site yet.");
        };
        let key = account::email_key(pepper.as_bytes(), &email);
        self.db
            .prepare("DELETE FROM account_codes WHERE created_at <= ?1")
            .bind(&[int(self.now - 60 * 60)])?
            .run()
            .await?;
        let Some(code) = account::code(&random::<32>()?) else {
            return self.refuse(503, "A code could not be made. Try again.");
        };
        let hash = account::code_hash(pepper.as_bytes(), purpose, &email, &code);
        // The count and the new code are one statement: requests that arrive together cannot
        // each see room for one more.
        let kept = self
            .db
            .prepare(
                "INSERT INTO account_codes (email_key, code_hash, created_at, expires_at, tries) \
                 SELECT ?1, ?2, ?3, ?4, 0 \
                 WHERE (SELECT COUNT(*) FROM account_codes WHERE email_key = ?1) < ?5 \
                 RETURNING id",
            )
            .bind(&[
                text(&key),
                text(&hash),
                int(self.now),
                int(self.now + account::CODE_SECONDS),
                int(account::CODES_AN_HOUR),
            ])?
            .first::<Value>(None)
            .await?;
        if kept.is_none() {
            return self.refuse(
                429,
                "That address was sent three codes this hour. Use the newest one, or try again later.",
            );
        }
        if !self.mail(&mail_key, &email, &letter(purpose, &code)).await {
            // A code nobody received is not one of the hour's three.
            self.db
                .prepare("DELETE FROM account_codes WHERE email_key = ?1 AND code_hash = ?2")
                .bind(&[text(&key), text(&hash)])?
                .run()
                .await?;
            return self.refuse(502, "The email could not be sent. Try again in a moment.");
        }
        self.ok(&json!({ "sent": true, "minutes": account::CODE_SECONDS / 60 }))
    }

    /// Sends a code's letter by the mail service (Resend's API).
    async fn mail(&self, key: &str, email: &str, (subject, body): &(String, String)) -> bool {
        let from = self
            .env
            .var("MAIL_FROM")
            .map(|value| value.to_string())
            .unwrap_or_else(|_| "Ghost <account@onghost.dev>".to_owned());
        let message = json!({
            "from": from,
            "to": [email],
            "subject": subject,
            "text": body,
        });
        let headers = Headers::new();
        if headers
            .set("Authorization", &format!("Bearer {key}"))
            .is_err()
            || headers.set("Content-Type", "application/json").is_err()
        {
            return false;
        }
        let mut init = RequestInit::new();
        init.with_method(Method::Post)
            .with_headers(headers)
            .with_body(Some(text(&message.to_string())));
        let Ok(request) = Request::new_with_init("https://api.resend.com/emails", &init) else {
            return false;
        };
        Fetch::Request(request)
            .send()
            .await
            .is_ok_and(|response| (200..300).contains(&response.status_code()))
    }

    /// Whether `typed` is a code this address was sent for `purpose` and can still use. Every
    /// try, right or wrong, counts against every code the address has out; a right one uses them
    /// all up.
    async fn code_passes(
        &self,
        pepper: &[u8],
        purpose: CodeFor,
        email: &str,
        typed: &str,
    ) -> Result<bool> {
        let key = account::email_key(pepper, email);
        // The try is spent first, in the statement that hands back the codes to compare with:
        // however many requests arrive together, only as many as there are tries left get any
        // code to be compared against.
        let rows = self
            .db
            .prepare(
                "UPDATE account_codes SET tries = tries + 1 \
                 WHERE email_key = ?1 AND expires_at > ?2 AND tries < ?3 \
                 RETURNING code_hash",
            )
            .bind(&[text(&key), int(self.now), int(account::CODE_TRIES)])?
            .all()
            .await?
            .results::<Value>()?;
        let kept: Vec<String> = rows
            .iter()
            .filter_map(|row| row.get("code_hash").and_then(Value::as_str))
            .map(str::to_owned)
            .collect();
        if !account::code_matches(&kept, pepper, purpose, email, typed) {
            return Ok(false);
        }
        self.db
            .prepare("DELETE FROM account_codes WHERE email_key = ?1")
            .bind(&[text(&key)])?
            .run()
            .await?;
        Ok(true)
    }

    /// Signs in with the code: the account is made if the address has none, and a session opens.
    async fn verify(&self, body: &Value) -> Result<Response> {
        let (Some(email), Some(typed)) = (
            field(body, "email").and_then(account::email),
            field(body, "code").and_then(account::typed_code),
        ) else {
            return self.refuse(400, WRONG_CODE);
        };
        let Some(pepper) = self.secret("ACCOUNT_PEPPER") else {
            return self.refuse(503, "Signing in is not set up on this site yet.");
        };
        if !self
            .code_passes(pepper.as_bytes(), CodeFor::Account, &email, &typed)
            .await?
        {
            return self.refuse(401, WRONG_CODE);
        }
        let id = account::token(&random::<16>()?);
        self.db
            .prepare(
                "INSERT INTO accounts (id, email, created_at, status, ver) \
                 VALUES (?1, ?2, ?3, 'none', 1) ON CONFLICT (email) DO NOTHING",
            )
            .bind(&[text(&id), text(&email), int(self.now)])?
            .run()
            .await?;
        let Some(row) = self.by("email", &email).await? else {
            return self.refuse(503, "The account could not be opened. Try again.");
        };
        let token = account::token(&random::<32>()?);
        let keep = self
            .db
            .prepare(
                "INSERT INTO account_sessions (token_hash, account_id, created_at, expires_at) \
                 VALUES (?1, ?2, ?3, ?4)",
            )
            .bind(&[
                text(&account::kept(&token)),
                text(&row.id),
                int(self.now),
                int(self.now + account::SESSION_SECONDS),
            ])?;
        let forget = self
            .db
            .prepare("DELETE FROM account_sessions WHERE expires_at <= ?1")
            .bind(&[int(self.now)])?;
        self.db.batch(vec![forget, keep]).await?;
        let mut summary = self.summary(&row).await?;
        summary["token"] = json!(token);
        self.ok(&summary)
    }

    /// Says whose computers a bot may ask, for the relay's page: a person who types the code that
    /// `start` mailed them for a bot has the account of that address. Signed for the one request
    /// `for` names, good for ten minutes, and nothing else: no session opens, no account is made,
    /// and which computers the account has is not said, because the site does not know them.
    async fn who(&self, body: &Value) -> Result<Response> {
        let (Some(email), Some(typed), Some(request)) = (
            field(body, "email").and_then(account::email),
            field(body, "code").and_then(account::typed_code),
            field(body, "for").and_then(account::request_tag),
        ) else {
            return self.refuse(400, WRONG_CODE);
        };
        let (Some(pepper), Some((key_id, key)), Ok(env)) = (
            self.secret("ACCOUNT_PEPPER"),
            self.secret("PLAN_SIGNING_KEY")
                .as_deref()
                .and_then(account::signing_key),
            self.env.var("PLAN_ENV").map(|value| value.to_string()),
        ) else {
            return self.refuse(503, "Signing in is not set up on this site yet.");
        };
        if !self
            .code_passes(pepper.as_bytes(), CodeFor::Bot, &email, &typed)
            .await?
        {
            return self.refuse(401, WRONG_CODE);
        }
        // Said only to somebody who reads this address's mail.
        let Some(row) = self.by("email", &email).await? else {
            return self.refuse(
                403,
                "That address has no Ghost account. Use the one you signed in with in Ghost, or type the code from Ghost instead.",
            );
        };
        let input = account::statement(&env, &key_id, &row.id, request, self.now);
        let signature = sign(&key, input.as_bytes()).await?;
        self.ok(&json!({ "who": account::entitlement(&input, &signature) }))
    }

    async fn by(&self, column: &str, value: &str) -> Result<Option<AccountRow>> {
        // `column` is one of this file's own words, never a caller's.
        self.db
            .prepare(format!(
                "SELECT {ACCOUNT_COLUMNS} FROM accounts WHERE {column} = ?1"
            ))
            .bind(&[text(value)])?
            .first::<AccountRow>(None)
            .await
    }

    /// The account a session token belongs to, when the token names a session that has not
    /// run out.
    async fn session(&self, header: Option<&str>) -> Result<Option<AccountRow>> {
        let Some(token) = account::bearer(header) else {
            return Ok(None);
        };
        self.db
            .prepare(format!(
                "SELECT {ACCOUNT_COLUMNS} FROM accounts WHERE id = \
                 (SELECT account_id FROM account_sessions WHERE token_hash = ?1 AND expires_at > ?2)"
            ))
            .bind(&[text(&account::kept(token)), int(self.now)])?
            .first::<AccountRow>(None)
            .await
    }

    /// Ends the session, and takes the computer it was for off the list when the app names it. The
    /// app does once the relay has given that computer's place back; while it has not, the
    /// computer stays listed, so it can be removed on another one.
    async fn sign_out(
        &self,
        row: &AccountRow,
        header: Option<&str>,
        body: &Value,
    ) -> Result<Response> {
        let mut done = Vec::new();
        if let Some(tag) = field(body, "computer").and_then(account::computer_tag) {
            done.push(self.off_the_list(row, tag)?);
        }
        if let Some(token) = account::bearer(header) {
            done.push(
                self.db
                    .prepare("DELETE FROM account_sessions WHERE token_hash = ?1")
                    .bind(&[text(&account::kept(token))])?,
            );
        }
        self.db.batch(done).await?;
        self.ok(&json!({ "signedOut": true }))
    }

    /// The statement that takes one computer off an account's list.
    fn off_the_list(&self, row: &AccountRow, tag: &str) -> Result<D1PreparedStatement> {
        self.db
            .prepare("DELETE FROM account_computers WHERE account_id = ?1 AND rid = ?2")
            .bind(&[text(&row.id), text(tag)])
    }

    // ------------------------------------------------------------------------------ the account

    /// What the account page shows: the address, the plan and what it allows, and the computers.
    async fn summary(&self, row: &AccountRow) -> Result<Value> {
        let state = row.billing();
        let paywall = self.paywall_from();
        let (plan, limit) = account::plan(&state, self.now, paywall);
        let computers = self
            .db
            .prepare(
                "SELECT rid, name, last_seen FROM account_computers \
                 WHERE account_id = ?1 ORDER BY last_seen DESC",
            )
            .bind(&[text(&row.id)])?
            .all()
            .await?
            .results::<Value>()?;
        Ok(json!({
            "account": { "id": row.id, "email": row.email },
            "plan": plan,
            "limit": limit,
            "freeLimit": account::FREE_LIMIT,
            // When the free number drops to `freeLimit`; none until the owner gives the date.
            "paywallFrom": paywall,
            "plusLimit": account::PLUS_LIMIT,
            "billing": {
                "status": state.status,
                "interval": row.billing_interval,
                "periodEnd": state.period_end,
                "cancelAt": state.cancel_at,
                // A payment failed and Stripe is retrying: when the limit drops if none works.
                "graceEnds": state
                    .past_due_since
                    .filter(|_| state.status == "past_due")
                    .map(|since| since + account::PAST_DUE_GRACE_SECONDS),
                "canManage": row.stripe_customer.is_some(),
                // Payments are set up on this site: without a Stripe key there is nothing to buy.
                "available": self.secret("STRIPE_KEY").is_some(),
            },
            "computers": computers,
            "maxComputers": account::MAX_COMPUTERS,
        }))
    }

    async fn me(&self, row: &AccountRow) -> Result<Response> {
        let summary = self.summary(row).await?;
        self.ok(&summary)
    }

    /// Signs an entitlement for this account on one computer, and notes the computer.
    async fn entitlement(&self, mut row: AccountRow, body: &Value) -> Result<Response> {
        let Some(tag) = field(body, "computer").and_then(account::computer_tag) else {
            return self.refuse(400, "That computer could not be read.");
        };
        let (Some((key_id, key)), Ok(env)) = (
            self.secret("PLAN_SIGNING_KEY")
                .as_deref()
                .and_then(account::signing_key),
            self.env.var("PLAN_ENV").map(|value| value.to_string()),
        ) else {
            return self.refuse(503, "Remote access plans are not set up on this site yet.");
        };
        let known = self
            .db
            .prepare("SELECT rid, last_seen FROM account_computers WHERE account_id = ?1")
            .bind(&[text(&row.id)])?
            .all()
            .await?
            .results::<ComputerRow>()?;
        let mut noted = Vec::new();
        if !known.iter().any(|one| one.rid == tag) {
            let seen: Vec<i64> = known.iter().map(|one| one.last_seen as i64).collect();
            if !account::room_for_computer(&seen, self.now) {
                return self.refuse(
                    409,
                    &format!(
                        "This account is signed in on {} computers already. Remove one in Settings, \
                         Remote access, then try again.",
                        account::MAX_COMPUTERS
                    ),
                );
            }
            // One that was not heard from for as long as a sign-in lasts is signed out by now.
            noted.push(
                self.db
                    .prepare(
                        "DELETE FROM account_computers WHERE account_id = ?1 AND last_seen <= ?2",
                    )
                    .bind(&[text(&row.id), int(self.now - account::SESSION_SECONDS)])?,
            );
        }
        noted.push(
            self.db
                .prepare(
                    "INSERT INTO account_computers (account_id, rid, name, first_seen, last_seen) \
                     VALUES (?1, ?2, ?3, ?4, ?4) \
                     ON CONFLICT (account_id, rid) DO UPDATE SET name = ?3, last_seen = ?4",
                )
                .bind(&[
                    text(&row.id),
                    text(tag),
                    text(&account::computer_name(field(body, "name"))),
                    int(self.now),
                ])?,
        );
        self.db.batch(noted).await?;
        // What is kept of the subscription mends itself: if no webhook has refreshed it for a
        // while, it is read from Stripe again before anything is signed. Stripe not answering
        // changes nothing, and what was kept is signed.
        if let Some(customer) = row.stripe_customer.clone()
            && row
                .synced_at
                .is_none_or(|at| self.now - at as i64 >= account::RESYNC_SECONDS)
            && self.sync(&row, &customer, false).await.is_ok()
            && let Some(fresh) = self.by("id", &row.id).await?
        {
            row = fresh;
        }
        // The version rises whenever the plan that is signed is not the one signed last: when
        // Stripe said something new, and also when time alone changed it (a week of grace after
        // a failed payment running out). An entitlement from before then is older, and loses.
        //
        // The rise is a compare-and-swap against the very state the plan was worked out from. A
        // webhook that lands between the read and the write makes the write find nothing, and
        // the plan is worked out again from what is kept now: a plan from a state that is gone
        // can never be signed under a newer version than the state that replaced it.
        let paywall = self.paywall_from();
        let mut settled = None;
        for _ in 0..3 {
            let state = row.billing();
            let (plan, limit) = account::plan(&state, self.now, paywall);
            let key = account::plan_key(plan, limit);
            if row.plan == key {
                settled = Some((plan, limit, row.ver as i64));
                break;
            }
            let raised = self
                .db
                .prepare(
                    "UPDATE accounts SET plan = ?2, ver = ver + 1 \
                     WHERE id = ?1 AND plan = ?3 AND ver = ?4 AND status = ?5 \
                     AND past_due_since IS ?6 RETURNING ver",
                )
                .bind(&[
                    text(&row.id),
                    text(&key),
                    text(&row.plan),
                    int(row.ver as i64),
                    text(&state.status),
                    opt_int(state.past_due_since),
                ])?
                .first::<Value>(None)
                .await?
                .and_then(|kept| kept.get("ver").and_then(Value::as_i64));
            if let Some(version) = raised {
                settled = Some((plan, limit, version));
                break;
            }
            let Some(fresh) = self.by("id", &row.id).await? else {
                return self.refuse(401, "Sign in first.");
            };
            row = fresh;
        }
        let Some((plan, limit, version)) = settled else {
            return self.refuse(503, "The account changed while this was asked. Try again.");
        };
        let input = account::entitlement_input(&Claims {
            env: &env,
            key_id: &key_id,
            account: &row.id,
            computer: tag,
            plan,
            limit,
            version,
            now: self.now,
        });
        let signature = sign(&key, input.as_bytes()).await?;
        self.ok(&json!({
            "entitlement": account::entitlement(&input, &signature),
            "plan": plan,
            "limit": limit,
            "expires": self.now + account::ENTITLEMENT_SECONDS,
        }))
    }

    /// Takes a computer off the account's list. The app that asked tells the relay, which gives
    /// the computer's place back.
    async fn forget(&self, row: &AccountRow, body: &Value) -> Result<Response> {
        let Some(tag) = field(body, "computer").and_then(account::computer_tag) else {
            return self.refuse(400, "That computer could not be read.");
        };
        self.off_the_list(row, tag)?.run().await?;
        self.me(row).await
    }

    // ----------------------------------------------------------------------------------- Stripe

    /// One request to Stripe's API. `Err` when Stripe could not be reached or did not answer
    /// JSON; an answer with an error status is returned for the caller to judge.
    async fn stripe(
        &self,
        method: Method,
        path: &str,
        form: Option<String>,
        idempotency: Option<&str>,
    ) -> std::result::Result<Answered, ()> {
        let key = self.secret("STRIPE_KEY").ok_or(())?;
        let headers = Headers::new();
        let set = |name: &str, value: &str| headers.set(name, value).map_err(|_| ());
        set("Authorization", &format!("Bearer {key}"))?;
        set("Stripe-Version", billing::API_VERSION)?;
        if form.is_some() {
            set("Content-Type", "application/x-www-form-urlencoded")?;
        }
        if let Some(idempotency) = idempotency {
            set("Idempotency-Key", idempotency)?;
        }
        let mut init = RequestInit::new();
        init.with_method(method).with_headers(headers);
        if let Some(form) = form {
            init.with_body(Some(text(&form)));
        }
        let request = Request::new_with_init(&format!("https://api.stripe.com{path}"), &init)
            .map_err(|_| ())?;
        let mut response = Fetch::Request(request).send().await.map_err(|_| ())?;
        let status = response.status_code();
        let body = response.text().await.map_err(|_| ())?;
        let body = serde_json::from_str::<Value>(&body).map_err(|_| ())?;
        Ok(Answered { status, body })
    }

    /// The subscription that decides a customer's plan, read from Stripe now.
    async fn subscription(&self, customer: &str) -> std::result::Result<billing::Subscription, ()> {
        let listed = self
            .stripe(
                Method::Get,
                &format!(
                    "/v1/subscriptions?{}",
                    billing::subscriptions_query(customer)
                ),
                None,
                None,
            )
            .await?;
        if listed.status != 200 {
            return Err(());
        }
        billing::subscription(&listed.body).ok_or(())
    }

    /// Reads a customer's subscriptions from Stripe and keeps what they say. With `end`, a
    /// subscription still running is cancelled first (a dispute, a fraud warning, a full refund).
    async fn sync(
        &self,
        row: &AccountRow,
        customer: &str,
        end: bool,
    ) -> std::result::Result<(), ()> {
        let customer = billing::id(customer, "cus_").ok_or(())?;
        let mut read = self.subscription(customer).await?;
        if end
            && matches!(read.status.as_str(), "active" | "trialing" | "past_due")
            && let Some(id) = read.id.clone()
        {
            let cancelled = self
                .stripe(
                    Method::Delete,
                    &format!("/v1/subscriptions/{id}"),
                    None,
                    None,
                )
                .await?;
            if cancelled.status != 200 {
                return Err(());
            }
            read = self.subscription(customer).await?;
        }
        let after = billing::kept(&row.billing(), &read, self.now);
        self.db
            .prepare(
                "UPDATE accounts SET status = ?2, billing_interval = ?3, period_end = ?4, \
                 cancel_at = ?5, past_due_since = ?6, synced_at = ?7 WHERE id = ?1",
            )
            .bind(&[
                text(&row.id),
                text(&after.status),
                read.interval.as_deref().map_or(JsValue::NULL, text),
                opt_int(after.period_end),
                opt_int(after.cancel_at),
                opt_int(after.past_due_since),
                int(self.now),
            ])
            .map_err(|_| ())?
            .run()
            .await
            .map_err(|_| ())?;
        Ok(())
    }

    /// The account's Stripe Customer, made the first time it is needed. The request carries the
    /// account's id as its idempotency key, so two at once make one customer.
    async fn customer(&self, row: &AccountRow) -> std::result::Result<String, ()> {
        if let Some(customer) = &row.stripe_customer {
            return billing::id(customer, "cus_").map(str::to_owned).ok_or(());
        }
        let made = self
            .stripe(
                Method::Post,
                "/v1/customers",
                Some(billing::customer_form(&row.email, &row.id)),
                Some(&format!("ghost-customer-{}", row.id)),
            )
            .await?;
        let customer = billing::answered_id(&made.body, "cus_")
            .filter(|_| made.status == 200)
            .ok_or(())?;
        self.db
            .prepare(
                "UPDATE accounts SET stripe_customer = ?2 WHERE id = ?1 AND stripe_customer IS NULL",
            )
            .bind(&[text(&row.id), text(&customer)])
            .map_err(|_| ())?
            .run()
            .await
            .map_err(|_| ())?;
        Ok(customer)
    }

    /// Opens Stripe's Checkout for Ghost Plus, by the month or the year.
    async fn checkout(&self, row: AccountRow, body: &Value) -> Result<Response> {
        const UNREACHED: &str = "Stripe could not be reached. Nothing was charged. Try again.";
        let Some(lookup) = field(body, "interval").and_then(billing::lookup_key) else {
            return self.refuse(400, "Choose monthly or yearly.");
        };
        if self.secret("STRIPE_KEY").is_none() {
            return self.refuse(503, "Ghost Plus is not on sale on this site yet.");
        }
        let Ok(customer) = self.customer(&row).await else {
            return self.refuse(502, UNREACHED);
        };
        // Stripe knows best whether this customer already pays: the kept state may be a moment old.
        if self.sync(&row, &customer, false).await.is_err() {
            return self.refuse(502, UNREACHED);
        }
        let fresh = self.by("id", &row.id).await?.unwrap_or(row);
        if matches!(fresh.status.as_str(), "active" | "trialing" | "past_due") {
            return self.refuse(
                409,
                "This account already has Ghost Plus. Use Manage subscription to change it.",
            );
        }
        let Ok(prices) = self
            .stripe(
                Method::Get,
                &format!("/v1/prices?{}", billing::price_query(lookup)),
                None,
                None,
            )
            .await
        else {
            return self.refuse(502, UNREACHED);
        };
        let Some(price) = billing::first_price(&prices.body).filter(|_| prices.status == 200)
        else {
            return self.refuse(503, "Ghost Plus is not on sale on this site yet.");
        };
        let Ok(session) = self
            .stripe(
                Method::Post,
                "/v1/checkout/sessions",
                Some(billing::checkout_form(
                    &customer,
                    &price,
                    &fresh.id,
                    &self.pages(),
                )),
                None,
            )
            .await
        else {
            return self.refuse(502, UNREACHED);
        };
        match billing::page(&session.body).filter(|_| session.status == 200) {
            Some(url) => self.ok(&json!({ "url": url })),
            None => self.refuse(502, UNREACHED),
        }
    }

    /// Opens Stripe's Customer Portal: change or cancel the plan, change the card, read invoices.
    async fn portal(&self, row: &AccountRow) -> Result<Response> {
        let Some(customer) = row
            .stripe_customer
            .as_deref()
            .and_then(|customer| billing::id(customer, "cus_"))
        else {
            return self.refuse(409, "This account has never had a subscription to manage.");
        };
        let Ok(session) = self
            .stripe(
                Method::Post,
                "/v1/billing_portal/sessions",
                Some(billing::portal_form(customer, &self.pages())),
                None,
            )
            .await
        else {
            return self.refuse(502, "Stripe could not be reached. Try again.");
        };
        match billing::page(&session.body).filter(|_| session.status == 200) {
            Some(url) => self.ok(&json!({ "url": url })),
            None => self.refuse(502, "Stripe could not be reached. Try again."),
        }
    }

    /// Stripe's webhook. Believed only when signed; then the customer's subscriptions are read
    /// from Stripe and kept. An event is noted once it has been handled, so Stripe's retries of
    /// one that failed are handled and its repeats of one that worked are not.
    async fn webhook(&self, request: &mut Request) -> Result<Response> {
        let signature = request.headers().get("Stripe-Signature")?;
        let body = request.bytes().await?;
        if body.len() > billing::MAX_EVENT {
            return self.refuse(413, "That is more than Stripe sends.");
        }
        let Some(secret) = self.secret("STRIPE_WEBHOOK_SECRET") else {
            return self.refuse(503, "Stripe is not set up on this site yet.");
        };
        if let Err(why) = billing::verify(&secret, signature.as_deref(), &body, self.now) {
            return self.refuse(400, why);
        }
        let Some(event) = serde_json::from_slice::<Value>(&body)
            .ok()
            .as_ref()
            .and_then(billing::event)
        else {
            // Signed, and not an event this site acts on: taken, so Stripe does not send it again.
            return self.ok(&json!({ "received": true, "handled": false }));
        };
        let seen = self
            .db
            .prepare("SELECT id FROM billing_events WHERE id = ?1")
            .bind(&[text(&event.id)])?
            .first::<Value>(None)
            .await?;
        if seen.is_some() {
            return self.ok(&json!({ "received": true, "handled": false }));
        }
        let customer = match (&event.customer, &event.charge) {
            (Some(customer), _) => Some(customer.clone()),
            (None, Some(charge)) => {
                let Ok(read) = self
                    .stripe(Method::Get, &format!("/v1/charges/{charge}"), None, None)
                    .await
                else {
                    return self.refuse(503, "Stripe could not be reached. Send it again.");
                };
                billing::charge_customer(&read.body)
            }
            (None, None) => None,
        };
        let row = match &customer {
            Some(customer) => self.by("stripe_customer", customer).await?,
            None => None,
        };
        if let (Some(row), Some(customer)) = (&row, &customer)
            && self.sync(row, customer, event.ends_plan).await.is_err()
        {
            return self.refuse(503, "Stripe could not be reached. Send it again.");
        }
        let note = self
            .db
            .prepare(
                "INSERT INTO billing_events (id, kind, received_at) VALUES (?1, ?2, ?3) \
                 ON CONFLICT (id) DO NOTHING",
            )
            .bind(&[text(&event.id), text(&event.kind), int(self.now)])?;
        let forget = self
            .db
            .prepare("DELETE FROM billing_events WHERE received_at <= ?1")
            .bind(&[int(self.now - 60 * 24 * 60 * 60)])?;
        self.db.batch(vec![forget, note]).await?;
        self.ok(&json!({ "received": true, "handled": row.is_some() }))
    }

    /// Deletes the account: a fresh code, then the Stripe Customer (which ends any
    /// subscription at once), then every row.
    async fn delete(&self, row: &AccountRow, body: &Value) -> Result<Response> {
        let Some(typed) = field(body, "code").and_then(account::typed_code) else {
            return self.refuse(
                400,
                "Type the code that was sent to this account's address.",
            );
        };
        let Some(pepper) = self.secret("ACCOUNT_PEPPER") else {
            return self.refuse(503, "Signing in is not set up on this site yet.");
        };
        if !self
            .code_passes(pepper.as_bytes(), CodeFor::Account, &row.email, &typed)
            .await?
        {
            return self.refuse(401, WRONG_CODE);
        }
        if let Some(customer) = row
            .stripe_customer
            .as_deref()
            .and_then(|customer| billing::id(customer, "cus_"))
        {
            let gone = self
                .stripe(
                    Method::Delete,
                    &format!("/v1/customers/{customer}"),
                    None,
                    None,
                )
                .await;
            // Already gone at Stripe is as good as deleted now.
            if !gone.is_ok_and(|answered| matches!(answered.status, 200 | 404)) {
                return self.refuse(
                    502,
                    "Stripe could not be reached, so the subscription could not be ended. Nothing was deleted. Try again.",
                );
            }
        }
        let id = text(&row.id);
        self.db
            .batch(vec![
                self.db
                    .prepare("DELETE FROM account_sessions WHERE account_id = ?1")
                    .bind(std::slice::from_ref(&id))?,
                self.db
                    .prepare("DELETE FROM account_computers WHERE account_id = ?1")
                    .bind(std::slice::from_ref(&id))?,
                self.db
                    .prepare("DELETE FROM accounts WHERE id = ?1")
                    .bind(std::slice::from_ref(&id))?,
            ])
            .await?;
        self.ok(&json!({ "deleted": true }))
    }
}
