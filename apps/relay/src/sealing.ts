/**
 * How a sign-in's secrets are kept so that nothing at rest here opens anything (docs/remote-sessions.md,
 * "Signing a bot in").
 *
 * A link's own token is what its computer checks at every call. This relay never stores it readable:
 * it is sealed (AES-256-GCM) under a key made from a secret that only the other side holds, the page
 * and then the bot, and of that secret only a hash is kept. `crates/ghost-remote/src/card.rs` seals
 * it on the computer; both are held to the same known answer in their tests.
 */
import { base64url, bytesOf } from "./common";

const LABEL = "ghost sign-in v1 ";
const NONCE_BYTES = 12;

/** What a secret is made into. Each use gives a key that says nothing about the others. */
export type Use = "code" | "seal" | "state";

/** 32 bytes made from `secret` for one use (HKDF-SHA256), as base64url. */
export async function derive(secret: string, use: Use): Promise<string> {
  const text = new TextEncoder();
  const key = await crypto.subtle.importKey("raw", text.encode(secret), "HKDF", false, [
    "deriveBits",
  ]);
  const bits = await crypto.subtle.deriveBits(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(0), info: text.encode(LABEL + use) },
    key,
    256,
  );
  return base64url(new Uint8Array(bits));
}

async function cipher(key: string, use: "encrypt" | "decrypt"): Promise<CryptoKey | null> {
  const raw = bytesOf(key);
  if (raw?.length !== 32) return null;
  return crypto.subtle.importKey("raw", raw, "AES-GCM", false, [use]);
}

/** Seals `text` under `key` (`derive`), bound to `about`: it opens for nothing else. */
export async function seal(key: string, text: string, about: string): Promise<string> {
  const cipherKey = await cipher(key, "encrypt");
  if (!cipherKey) throw new Error("not a key");
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const utf8 = new TextEncoder();
  const sealed = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: "AES-GCM", iv: nonce, additionalData: utf8.encode(LABEL + about) },
      cipherKey,
      utf8.encode(text),
    ),
  );
  const whole = new Uint8Array(nonce.length + sealed.length);
  whole.set(nonce);
  whole.set(sealed, nonce.length);
  return base64url(whole);
}

/** Opens what `seal` sealed, or null when the key, what it is about or a single bit is wrong. */
export async function open(key: string, sealed: string, about: string): Promise<string | null> {
  const cipherKey = await cipher(key, "decrypt");
  const whole = bytesOf(sealed);
  if (!cipherKey || !whole || whole.length <= NONCE_BYTES) return null;
  try {
    const text = await crypto.subtle.decrypt(
      {
        name: "AES-GCM",
        iv: whole.slice(0, NONCE_BYTES),
        additionalData: new TextEncoder().encode(LABEL + about),
      },
      cipherKey,
      whole.slice(NONCE_BYTES),
    );
    return new TextDecoder().decode(text);
  } catch {
    return null;
  }
}

/** What a sealed link token is bound to: the computer and the link it belongs to. */
export const aboutLink = (host: string, bot: string) => `link ${host} ${bot}`;
