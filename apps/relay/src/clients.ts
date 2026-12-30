/**
 * Who asks: the program that wants to be linked, by its own description and by where its answer
 * goes (docs/remote-sessions.md, "Signing a bot in").
 *
 * Two kinds of program exist. One is named by an https address that describes it (a client metadata
 * document): that address is the only thing here that proves anything. The other registered itself a
 * moment ago with whatever it liked to say, which proves nothing and so is not kept: its id carries
 * what it said. Everything either calls itself is text from outside.
 */
import { base64url, bytesOf, sha256 } from "./common";

const MAX_NAME = 48;
export const MAX_REDIRECT = 2048;
/** Redirects one program may register. */
const MAX_REDIRECTS = 12;
const DOCUMENT_BYTES = 16 * 1024;
const DOCUMENT_WAIT_MS = 5_000;
const DOCUMENT_KEPT_MS = 10 * 60_000;
const MAX_DOCUMENTS = 128;

/**
 * What a program calls itself, as a person may be shown it: one line of at most 48 characters,
 * without controls, invisible characters or marks that turn the direction of the text round it.
 */
export function plainName(given: unknown): string {
  if (typeof given !== "string") return "";
  const kept = given
    .slice(0, 1000)
    .normalize("NFKC")
    // Controls, formats (direction, joiners), surrogates, private and unassigned characters.
    .replace(/\s+/gu, " ")
    .replace(/[\p{C}\p{Zl}\p{Zp}\u115f\u1160\u2800\u3164\uffa0]/gu, "")
    // A letter carries two marks at most: more of them climb over the lines around it.
    .replace(/(\p{M}{2})\p{M}+/gu, "$1")
    .replace(/ {2,}/g, " ")
    .trim();
  return [...kept].slice(0, MAX_NAME).join("").trim();
}

// ----------------------------------------------------------------------------------- redirects

/** Where an answer goes. `site` is a host, or empty for a program on the device the page is on. */
export interface Place {
  readonly site: string;
  readonly kind: "site" | "loopback" | "app";
}

/**
 * Schemes that run something, open a file or a system tool, or are the web without its lock. A
 * program's own scheme is told from these by not being here: there is no list of good ones.
 */
const REFUSED_SCHEMES = new Set([
  ...[
    "javascript",
    "vbscript",
    "livescript",
    "data",
    "blob",
    "filesystem",
    "about",
    "file",
    "view",
  ],
  ...["view-source", "jar", "resource", "chrome", "chrome-extension", "chrome-untrusted", "edge"],
  ...["opera", "brave", "vivaldi", "moz-extension", "moz-icon", "safari-extension", "devtools"],
  ...["safari-web-extension", "extension", "wyciwyg", "mhtml", "mk", "res", "its", "hcp", "shell"],
  ...["intent", "android-app", "android-resource", "content", "market", "package"],
  ...["http", "https", "ws", "wss", "ftp", "ftps", "sftp", "tftp", "gopher", "ssh", "telnet"],
  ...["rlogin", "rsh", "tn3270", "smb", "cifs", "afp", "nfs", "dav", "davs", "webdav", "unc"],
  ...["ldap", "ldaps", "dict", "news", "nntp", "snews", "finger", "irc", "ircs", "svn", "git"],
  ...["mailto", "tel", "callto", "sms", "smsto", "mms", "mmsto", "facetime", "facetime-audio"],
  ...["facetime-group", "sip", "sips", "xmpp", "geo", "maps", "webcal", "feed", "magnet", "urn"],
  ...["itms", "itmss", "itms-apps", "itms-appss", "itms-services", "itms-beta", "macappstore"],
  ...["prefs", "app-prefs", "app-settings", "shortcuts", "workflow", "applescript", "help"],
  ...["osascript", "automator", "terminal", "x-man-page", "message", "calshow", "photos-redirect"],
  ...["search", "search-ms", "microsoft-edge", "onenote", "onenote-cmd", "vscode-file", "jnlp"],
  ...["jnlps", "jdbc", "steam", "vnc", "rdp", "teamviewer", "x-callback-url", "tg", "cmd"],
  ...["powershell", "wsl", "bitlocker", "windowsdefender", "ldapadmin", "mapi", "outlookfeed"],
]);
/** Whole families of them: Windows' settings and Office (`ms-...`), Apple's own tools. */
const REFUSED_FAMILIES = /^(?:ms-|microsoft|x-apple|com\.apple\.|apple-|windows|win-|x-web-|web\+)/;
/** A scheme as an app gives itself one. A single letter is a drive on Windows. */
const APP_SCHEME = /^[a-z][a-z0-9+.-]{2,63}$/;

const LOOPBACK = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Where `uri` leads, or null when an answer may not go there: https anywhere, http only on the
 * device itself, or an app's own scheme that is none of those above.
 */
export function placeOf(uri: string): Place | null {
  if (uri.length === 0 || uri.length > MAX_REDIRECT) return null;
  // Letters, digits and signs only: no space, no control, nothing a browser would take out, and
  // no backslash, which it would turn round.
  if (!/^[\x21-\x7e]+$/.test(uri) || uri.includes("\\") || uri.includes("#")) return null;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;
  const scheme = url.protocol.slice(0, -1);
  // The scheme as written, too: what is compared later is the text, not what was read of it.
  if (!uri.toLowerCase().startsWith(`${scheme}:`)) return null;
  if (scheme === "https" || scheme === "http") {
    if (!uri.toLowerCase().startsWith(`${scheme}://`)) return null;
    if (LOOPBACK.has(url.hostname)) return { site: "", kind: "loopback" };
    if (scheme === "http" || url.hostname === "") return null;
    return { site: url.host, kind: "site" };
  }
  if (!APP_SCHEME.test(scheme) || REFUSED_SCHEMES.has(scheme) || REFUSED_FAMILIES.test(scheme))
    return null;
  // `scheme:/path` or `scheme://host/path`: something for the app to open, not text to run.
  if (!uri.slice(scheme.length + 1).startsWith("/")) return null;
  return { site: "", kind: "app" };
}

/** A redirect as it is compared: letter for letter, but for the port of a loopback address. */
function compared(uri: string, place: Place): string {
  if (place.kind !== "loopback") return uri;
  return uri.replace(/^(https?:\/\/(?:localhost|127\.0\.0\.1|\[::1\])):\d{1,5}(?=[/?]|$)/i, "$1");
}

// -------------------------------------------------------------------------------- who they are

export interface Client {
  readonly id: string;
  /** What it calls itself, made plain; may be empty. */
  readonly name: string;
  /** The host of the document that describes it; null for a program that registered itself. */
  readonly host: string | null;
  /** Whether it named this redirect, by its hash or in its document. */
  readonly names: (uri: string, place: Place) => Promise<boolean>;
}

/**
 * Whether the page's answer goes to the very site that describes the program. Then its name is
 * proven: nobody else can put a document there. An answer to a program on the person's own device
 * proves nothing, whatever the document says: any program can listen there.
 */
export function isProven(client: Client, place: Place): boolean {
  if (client.host === null || place.kind !== "site") return false;
  const host = place.site.replace(/:\d+$/, "");
  return (
    host === client.host || host.endsWith(`.${client.host}`) || client.host.endsWith(`.${host}`)
  );
}

// ------------------------------------------------------------------- programs that register

const REGISTERED = /^ghost_([A-Za-z0-9_-]{4,900})$/;
/** Enough of a hash to tell one redirect from another; nothing rests on it (`register`). */
const REDIRECT_CHARS = 16;

/** How a program shows who it is when it exchanges a code. None of the three proves anything. */
const METHODS = ["none", "client_secret_post", "client_secret_basic"] as const;
type Method = (typeof METHODS)[number];

export type Registration =
  | { readonly answer: Record<string, unknown> }
  | {
      readonly error: "invalid_redirect_uri" | "invalid_client_metadata";
      readonly description: string;
    };

/**
 * Registers a program (RFC 7591). Anybody may register anything, so nothing is kept: the id is what
 * it said, its name and a hash of each redirect, and is read again when it comes back. Writing such
 * an id by hand gives exactly what registering gives.
 */
export async function register(said: unknown, now = Date.now()): Promise<Registration> {
  const wrong = (description: string): Registration => ({
    error: "invalid_client_metadata",
    description,
  });
  if (said === null || typeof said !== "object" || Array.isArray(said))
    return wrong("Send a JSON object.");
  const asked = said as Record<string, unknown>;
  const grants = strings(asked.grant_types);
  const byCode =
    grants?.length === 1 && grants[0] === "urn:ietf:params:oauth:grant-type:device_code";
  const redirects = strings(asked.redirect_uris) ?? [];
  if (asked.redirect_uris !== undefined && strings(asked.redirect_uris) === null)
    return { error: "invalid_redirect_uri", description: "redirect_uris is a list of addresses." };
  if (redirects.length > MAX_REDIRECTS)
    return { error: "invalid_redirect_uri", description: `At most ${MAX_REDIRECTS} redirects.` };
  if (redirects.length === 0 && !byCode)
    return { error: "invalid_redirect_uri", description: "Name at least one redirect." };
  const hashes: string[] = [];
  for (const uri of redirects) {
    const place = placeOf(uri);
    if (!place)
      return {
        error: "invalid_redirect_uri",
        description:
          "A redirect is an https address, an http address of this device, or an app's own scheme.",
      };
    hashes.push((await sha256(compared(uri, place))).slice(0, REDIRECT_CHARS));
  }
  const method = METHODS.find((one) => one === asked.token_endpoint_auth_method);
  // Left out it means a secret by the header, as the standard has it.
  const shows: Method =
    asked.token_endpoint_auth_method === undefined ? "client_secret_basic" : (method ?? "none");
  const name = plainName(asked.client_name);
  const id = `ghost_${base64url(new TextEncoder().encode(JSON.stringify([name, ...new Set(hashes)])))}`;
  if (!REGISTERED.test(id)) return wrong("That is too long to register.");
  return {
    answer: {
      client_id: id,
      client_id_issued_at: Math.floor(now / 1000),
      ...(name === "" ? {} : { client_name: name }),
      redirect_uris: redirects,
      grant_types: byCode ? grants : ["authorization_code", "refresh_token"],
      response_types: byCode ? [] : ["code"],
      token_endpoint_auth_method: shows,
      // A program that wants a secret gets one. Nothing rests on it: it is the same for everybody
      // who registers these words, and no answer here depends on it.
      ...(shows === "none"
        ? {}
        : {
            client_secret: await sha256(`ghost sign-in client ${id}`),
            client_secret_expires_at: 0,
          }),
    },
  };
}

function strings(value: unknown): string[] | null {
  return Array.isArray(value) && value.every((one) => typeof one === "string") ? value : null;
}

function registered(id: string): Client | null {
  const said = REGISTERED.exec(id)?.[1];
  const bytes = said === undefined ? null : bytesOf(said);
  if (!bytes) return null;
  let parts: string[] | null;
  try {
    parts = strings(
      JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(bytes)),
    );
  } catch {
    return null;
  }
  if (!parts || parts.length === 0 || parts.length > 1 + MAX_REDIRECTS) return null;
  const [name = "", ...hashes] = parts;
  return {
    id,
    // Made plain again: the id came back from outside.
    name: plainName(name),
    host: null,
    names: async (uri, place) =>
      hashes.includes((await sha256(compared(uri, place))).slice(0, REDIRECT_CHARS)),
  };
}

// ------------------------------------------------------------------- programs with a document

/** Names that lead nowhere but inside. */
const INSIDE =
  /(?:^|\.)(?:localhost|local|internal|intranet|lan|home|corp|private|arpa|invalid|onion)$/;

/**
 * The address of a program's document, or null when it is none we ask: https on its own port, a
 * name and no number, a path, nothing the parser would write differently, and none of our own hosts
 * (`own`), where a request from here could mean something it does not mean from outside.
 */
export function documentAddress(id: string, own: readonly string[]): URL | null {
  if (id.length > 1024 || !/^https:\/\/[\x21-\x7e]+$/.test(id)) return null;
  let url: URL;
  try {
    url = new URL(id);
  } catch {
    return null;
  }
  if (url.href !== id || url.protocol !== "https:" || url.port !== "") return null;
  if (url.username !== "" || url.password !== "" || id.includes("#")) return null;
  if (url.pathname === "/" || /\/\.{1,2}(?:\/|$)/.test(url.pathname)) return null;
  const host = url.hostname;
  if (host.length > 253 || !/^(?:[a-z0-9_-]{1,63}\.)+[a-z][a-z0-9-]{1,62}$/.test(host)) return null;
  if (INSIDE.test(host)) return null;
  if (own.some((one) => host === one || host.endsWith(`.${one}`))) return null;
  return url;
}

interface Document {
  readonly name: string;
  readonly redirects: readonly string[];
}

/** The documents read in the last ten minutes, in this Worker's memory only. */
const documents = new Map<string, { readonly at: number; readonly said: Document }>();

/** At most `most` bytes of a body as text, or null when there is more. */
export async function upTo(
  body: ReadableStream<Uint8Array> | null,
  most: number,
): Promise<string | null> {
  const reader = body?.getReader();
  if (!reader) return "";
  const parts: Uint8Array[] = [];
  let length = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.byteLength;
    if (length > most) {
      await reader.cancel().catch(() => {});
      return null;
    }
    parts.push(value);
  }
  const whole = new Uint8Array(length);
  let at = 0;
  for (const part of parts) {
    whole.set(part, at);
    at += part.byteLength;
  }
  return new TextDecoder().decode(whole);
}

/** Reads a program's document. Null for anything that is not one, which is never remembered. */
async function read(address: URL): Promise<Document | null> {
  const id = address.href;
  const now = Date.now();
  const kept = documents.get(id);
  if (kept && now - kept.at < DOCUMENT_KEPT_MS) return kept.said;
  let text: string | null;
  try {
    const signal = AbortSignal.timeout(DOCUMENT_WAIT_MS);
    const response = await fetch(id, {
      // Another address is another program: it would have to say so itself.
      redirect: "manual",
      headers: { Accept: "application/json", "User-Agent": "Ghost (+https://onghost.dev)" },
      signal,
    });
    const type = response.headers.get("Content-Type") ?? "";
    if (response.status !== 200 || !/^application\/(?:[\w.+-]+\+)?json\b/i.test(type)) {
      await response.body?.cancel().catch(() => {});
      return null;
    }
    text = await upTo(response.body, DOCUMENT_BYTES);
  } catch {
    return null;
  }
  if (text === null) return null;
  let said: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    said = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  // The document names the very address it was read at, letter for letter: a copy of somebody
  // else's document proves nothing. One that carries a secret is none, by the standard.
  const redirects = strings(said.redirect_uris);
  const method = said.token_endpoint_auth_method;
  if (said.client_id !== id || !redirects || redirects.length === 0) return null;
  if (said.client_secret !== undefined || said.client_secret_expires_at !== undefined) return null;
  if (typeof method === "string" && method.startsWith("client_secret")) return null;
  const document: Document = {
    name: plainName(said.client_name),
    redirects: redirects.slice(0, 64),
  };
  // The oldest goes when there are many: a Map keeps the order things came in.
  documents.delete(id);
  documents.set(id, { at: now, said: document });
  for (const oldest of documents.keys()) {
    if (documents.size <= MAX_DOCUMENTS) break;
    documents.delete(oldest);
  }
  return document;
}

/** The program an id names, or null when it names none that can be asked for. */
export async function clientOf(id: string, own: readonly string[]): Promise<Client | null> {
  if (id.startsWith("ghost_")) return registered(id);
  const address = documentAddress(id, own);
  if (!address) return null;
  const document = await read(address);
  if (!document) return null;
  return {
    id,
    name: document.name,
    host: address.hostname,
    names: async (uri, place) =>
      document.redirects.some((one) => {
        const named = placeOf(one);
        return named !== null && compared(one, named) === compared(uri, place);
      }),
  };
}
