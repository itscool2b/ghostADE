/** What every part of the relay uses: ids, hashes, base64url, and the plain JSON answers. */

export const PREFIX = "/api/remote/v1/";
/** 16 random bytes, base64url. */
export const HOST_ID = /^[A-Za-z0-9_-]{22}$/;
/** 32 random bytes, base64url. */
export const SECRET = /^[A-Za-z0-9_-]{43}$/;
/** 8 random bytes, base64url. */
export const BOT_ID = /^[A-Za-z0-9_-]{11}$/;

export const HEADERS = { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" };

export function json(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...HEADERS, "Content-Type": "application/json", ...headers },
  });
}

export const notFound = (headers: Record<string, string> = {}) =>
  json(404, { error: "not_found" }, headers);

/** Bytes as unpadded base64url. */
export function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

/** The bytes of unpadded base64url, or null when it is not that. */
export function bytesOf(text: string): Uint8Array<ArrayBuffer> | null {
  if (!/^[A-Za-z0-9_-]*$/.test(text)) return null;
  try {
    return Uint8Array.from(atob(text.replaceAll("-", "+").replaceAll("_", "/")), (char) =>
      char.charCodeAt(0),
    );
  } catch {
    return null;
  }
}

/** The address a limit counts by: an IPv6 network, since one subscriber holds a whole /64. */
export function network(address: string): string {
  if (!address.includes(":")) return address;
  const [head = "", tail] = address.toLowerCase().split("::");
  const groups = head.split(":").filter(Boolean);
  // "::" stands for the zero groups left out; only the first four groups matter here.
  while (groups.length < 4 && tail !== undefined) groups.push("0");
  return groups.slice(0, 4).join(":");
}

export function randomId(bytes: number): string {
  return base64url(crypto.getRandomValues(new Uint8Array(bytes)));
}

export async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return base64url(new Uint8Array(digest));
}

/** Compares two hashes without stopping at the first difference. */
export function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let index = 0; index < a.length; index += 1)
    diff |= a.charCodeAt(index) ^ b.charCodeAt(index);
  return diff === 0;
}
