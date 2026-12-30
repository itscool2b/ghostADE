// The browser's half of the remote channel, held to the vectors the desktop's half is held to.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import type { ChatSnapshot } from "../../desktop/src/bindings.ts";
import { Channel, decode, encode, importSecret, randomBytes } from "../app/remote/channel.ts";
import { chatShortcut, takePairingLink } from "../app/remote/link.ts";
import {
  draftFor,
  previewUrl,
  storedPictures,
  updateQueue,
  validatePhotos,
  withPhotos,
} from "../app/remote/messages.ts";

interface Vectors {
  secret: string;
  client_nonce: string;
  host_nonce: string;
  context: string;
  client_to_host: [string, string][];
  host_to_client: [string, string][];
}

const vectors: Vectors = JSON.parse(
  await readFile(
    new URL("../../../crates/ghost-remote/tests/vectors.json", import.meta.url),
    "utf8",
  ),
);

async function channels(context = vectors.context, secret = vectors.secret) {
  const key = await importSecret(decode(secret, 32)!);
  const client = decode(vectors.client_nonce, 16)!;
  const host = decode(vectors.host_nonce, 16)!;
  return {
    client: await Channel.create("client", key, client, host, context),
    host: await Channel.create("host", key, client, host, context),
  };
}

test("seals and opens exactly what the desktop does", async () => {
  const { client, host } = await channels();
  assert.ok(vectors.client_to_host.length >= 3 && vectors.host_to_client.length >= 3);
  for (const [plain, sealed] of vectors.client_to_host) {
    assert.equal(await client.seal(plain), sealed);
    assert.equal(await host.open(sealed), plain);
  }
  for (const [plain, sealed] of vectors.host_to_client) {
    assert.equal(await host.seal(plain), sealed);
    assert.equal(await client.open(sealed), plain);
  }
});

test("opens only the next message, sealed with the same key for the same credential", async () => {
  const { client, host } = await channels();
  const first = await client.seal("one");
  const second = await client.seal("two");
  // Out of order, replayed, echoed back or changed: all refused, and nothing is lost.
  await assert.rejects(host.open(second));
  await assert.rejects(client.open(first));
  const changed = decode(first)!;
  changed[0] ^= 1;
  await assert.rejects(host.open(encode(changed)));
  await assert.rejects(host.open("not base64!"));
  assert.equal(await host.open(first), "one");
  await assert.rejects(host.open(first));
  assert.equal(await host.open(second), "two");

  const sealed = await (await channels()).client.seal("for this device");
  await assert.rejects((await channels("device|another")).host.open(sealed));
  await assert.rejects(
    (await channels(vectors.context, encode(new Uint8Array(32)))).host.open(sealed),
  );
  assert.equal(await (await channels()).host.open(sealed), "for this device");
});

test("a stored key can be used and never read", async () => {
  const key = await importSecret(randomBytes(32));
  assert.equal(key.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("raw", key));
});

test("ids and keys decode only in their one canonical spelling", () => {
  const key = randomBytes(32);
  const text = encode(key);
  assert.equal(text.length, 43);
  assert.deepEqual(decode(text, 32), key);
  assert.equal(decode(text, 16), null);
  assert.equal(decode(`${text}=`), null);
  assert.equal(decode("a+b/"), null);
  assert.equal(decode("A"), null);
  assert.deepEqual(decode("AA"), new Uint8Array([0]));
  assert.equal(decode("AB"), null);
  assert.deepEqual(decode(""), new Uint8Array(0));
});

/** An address bar and history that record what the page did to them. */
function addressOf(href: string) {
  const url = new URL(href);
  const replaced: { state: unknown; url: string }[] = [];
  const address = {
    location: { hash: url.hash, pathname: url.pathname, search: url.search },
    history: {
      state: { usr: null, key: "default", idx: 0 },
      replaceState(state: unknown, _unused: string, next?: string | URL | null) {
        replaced.push({ state, url: String(next) });
        address.location.hash = "";
      },
    },
  };
  return { address, replaced };
}

test("a pairing link leaves the address the moment it is taken, keeping the router's entry", () => {
  const { address, replaced } = addressOf(
    "https://onghost.dev/remote?relay=ws://127.0.0.1:8799#aaaa.bbbb.cccc",
  );
  assert.equal(takePairingLink(address), "#aaaa.bbbb.cccc");
  assert.deepEqual(replaced, [
    {
      state: { usr: null, key: "default", idx: 0 },
      url: "/remote?relay=ws://127.0.0.1:8799",
    },
  ]);
  // Nothing is left to take, and nothing more is rewritten.
  assert.equal(takePairingLink(address), "");
  assert.equal(replaced.length, 1);
});

test("every link is taken, not only the one the page loaded with", () => {
  const { address } = addressOf("https://onghost.dev/remote");
  assert.equal(takePairingLink(address), "");
  // A second computer's code scanned while the page is open changes only the part after `#`.
  address.location.hash = "#second.link.key";
  assert.equal(takePairingLink(address), "#second.link.key");
  address.location.hash = "#third.link.key";
  assert.equal(takePairingLink(address), "#third.link.key");
  // A bare `#` is no link.
  address.location.hash = "#";
  assert.equal(takePairingLink(address), "");
});

test("a draft stays with one computer and chat and retries reuse only the same message", () => {
  const client = {};
  const draft = draftFor(client, "one", "c");
  assert.equal(draft.begin(), null);
  draft.edit({ text: "hello" });
  assert.equal(draftFor(client, "one", "c").read().text, "hello");
  assert.equal(draftFor(client, "one", null).read().text, "");
  assert.equal(draftFor(client, "one", "d").read().text, "");
  assert.equal(draftFor(client, "two", "c").read().text, "");
  const id = draft.begin()?.messageId;
  assert.ok(id);
  draft.edit({ text: "lost" });
  assert.equal(draft.begin(), null);
  draft.fail(new Error("Offline"));
  assert.equal(draft.read().text, "hello");
  assert.equal(draft.read().error, "Offline");
  assert.equal(draft.begin()?.messageId, id);
  draft.fail(new Error("Offline"));
  draft.edit({ text: "changed" });
  assert.notEqual(draft.begin()?.messageId, id);
  draft.clear();
  assert.equal(draft.read().text, "");
});

test("pictures travel in verified chunks before one send and clean up partial uploads", async () => {
  const file = new File(["abc"], "frame.png", { type: "image/png" });
  const calls: string[] = [];
  const progress: number[] = [];
  const request = async (body: Record<string, unknown>) => {
    calls.push(String(body.op));
    if (body.op === "upload_begin") {
      assert.equal(body.size, 3);
      assert.equal(body.sha256, "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
      return { upload_id: "first", chunk: 2 };
    }
    assert.equal(body.upload_id, "first");
    if (body.op === "upload_chunk") {
      assert.equal(body.data, body.index === 0 ? "YWI=" : "Yw==");
      return { received: body.index === 0 ? 2 : 3, complete: body.index === 1 };
    }
  };
  const sent = await withPhotos(
    [file],
    request,
    async (ids) => {
      assert.deepEqual(ids, ["first"]);
      calls.push("send");
      return "sent";
    },
    (bytes) => progress.push(bytes),
  );
  assert.equal(sent, "sent");
  assert.deepEqual(progress, [2, 3]);
  assert.deepEqual(calls, ["upload_begin", "upload_chunk", "upload_chunk", "send", "upload_abort"]);
  calls.length = 0;
  await assert.rejects(
    withPhotos(
      [file],
      async (body) => {
        const answer = await request(body);
        return body.op === "upload_chunk" ? { received: 2, complete: true } : answer;
      },
      async () => assert.fail("sent a partial image"),
      () => {},
    ),
    /intact/,
  );
  assert.deepEqual(calls, ["upload_begin", "upload_chunk", "upload_abort"]);
});

test("photo limits and local-only previews reject invalid or active formats", () => {
  const file = new File(["abc"], "frame.gif", { type: "image/gif" });
  assert.throws(() => validatePhotos(Array(9).fill(file)), /8 images/);
  assert.throws(
    () => validatePhotos([new File(["svg"], "x.svg", { type: "image/svg+xml" })]),
    /PNG/,
  );
  assert.throws(
    () => validatePhotos([{ ...file, type: "image/jpeg", size: 8 * 1024 * 1024 + 1 } as File]),
    /8 MB/,
  );
  const preview = { mime: "image/png" as const, width: 8, height: 8, data: "YQ==" };
  assert.equal(previewUrl(preview), "data:image/png;base64,YQ==");
  for (const data of ["file:///tmp/a", "https://untrusted.invalid/", "../project.png", ""]) {
    assert.throws(() => previewUrl({ ...preview, data }), /invalid/);
  }
  assert.throws(() => previewUrl({ ...preview, width: 0 }), /invalid/);
});

test("identical queued messages keep distinct ids through holds and turn starts", () => {
  let snapshot = { queue: [] } as unknown as ChatSnapshot;
  for (const id of ["first", "second", "first"]) {
    snapshot = updateQueue(snapshot, {
      type: "prompt_lifecycle",
      state: "queued",
      prompt_id: id,
      preview: "Again",
      held: id === "second",
    });
  }
  assert.equal(snapshot.queue.length, 2);
  snapshot = updateQueue(snapshot, { type: "turn_started", turn_id: "turn", prompt_id: "first" });
  assert.equal(snapshot.queue[0]?.prompt_id, "second");
  assert.equal(snapshot.queue[0]?.held, true);
  snapshot = updateQueue(snapshot, {
    type: "prompt_lifecycle",
    state: "cancelled",
    prompt_id: "second",
    preview: null,
  });
  assert.equal(snapshot.queue.length, 0);
});

test("a message that came back from the agent waits where the computer says", () => {
  let snapshot = { queue: [] } as unknown as ChatSnapshot;
  const queued = (id: string, place?: number, held = false) => {
    snapshot = updateQueue(snapshot, {
      type: "prompt_lifecycle",
      state: "queued",
      prompt_id: id,
      preview: id,
      held,
      ...(place === undefined ? {} : { place }),
    });
    return snapshot.queue.map((row) => row.prompt_id);
  };
  queued("first");
  assert.deepEqual(queued("second"), ["first", "second"]);
  // The turn did not read it: it goes next, before what was written after it.
  assert.deepEqual(queued("back", 0), ["back", "first", "second"]);
  assert.deepEqual(queued("second", 1, true), ["back", "second", "first"]);
  assert.equal(snapshot.queue[1]?.held, true);
  // An edit says no place, and an older Ghost none at all: nothing moves.
  assert.deepEqual(queued("second"), ["back", "second", "first"]);
  assert.deepEqual(queued("third"), ["back", "second", "first", "third"]);
});

test("step images recognize canonical saved Markdown and never load a file path or URL", () => {
  const hash = "f".repeat(64);
  const inline = `![Page](<aura-image:${hash}>)`;
  const plain = `![Frame](aura-image:${hash})`;
  const other = "![Remote](https://example.invalid/track.png) ![Path](file:///private/photo.png)";
  const result = storedPictures(inline + other + plain);
  assert.equal(result.body, other);
  assert.deepEqual(result.pictures, [
    { name: "Page", hash },
    { name: "Frame", hash },
  ]);
  assert.equal(storedPictures(`![Invalid](<aura-image:${hash}x>)`).pictures.length, 0);
  assert.deepEqual(storedPictures(inline.repeat(16)).pictures, [{ name: "Page", hash }]);
  const many = storedPictures(
    Array.from({ length: 16 }, (_, index) => inline.replace("Page", `Page ${index}`)).join("\n"),
  );
  assert.equal(many.pictures.length, 8);
  assert.doesNotMatch(many.body, /aura-image/);
});

test("a chat shortcut holds no credential and is distinct from a pairing link", () => {
  const computer = "abcdef1234567890_-XYZW";
  assert.deepEqual(chatShortcut(`#chat=${computer}.chat_42`), { computer, chat: "chat_42" });
  for (const value of [
    "#aaaa.bbbb.cccc",
    "#chat=abc.x",
    `#chat=${computer}.x.secret`,
    `#chat=${computer}.../file`,
  ]) {
    assert.equal(chatShortcut(value), null);
  }
});
