import { describe, expect, it, vi } from "vitest";
import type { ComposerTransport } from "./composer";
import { ComposerDraftStore, composerDraft } from "./composerDraft";

function fake(): ComposerTransport {
  return {
    draft: vi.fn(async () => ({
      input: { text: "saved", attachments: [], mentions: [] },
      files: [],
    })),
    saveDraft: vi.fn(async () => {}),
    pick: vi.fn(async () => null),
    import: vi.fn(async () => ({
      id: "image",
      name: "image.png",
      bytes: 10,
      mime: "image/png",
      image: true,
    })),
    paste: vi.fn(async () => ({
      id: "image",
      name: "image.png",
      bytes: 10,
      mime: "image/png",
      image: true,
    })),
    mentions: vi.fn(async () => []),
    send: vi.fn(async () => ({ prompt_id: "prompt", queued: false })),
  };
}

describe("durable composer draft coordination", () => {
  it("keeps a failed first send and its files through an in-flight draft load", async () => {
    const api = fake();
    const store = new ComposerDraftStore("chat", api);
    const file = await api.import("chat", "image.png");
    const loading = new ComposerDraftStore("new", api);
    for (const draft of [store, loading]) {
      draft.recoverFirst("first", [file]);
      await Promise.resolve();
      await draft.flush();
      expect(draft.input()).toEqual({
        text: "first\n\nsaved",
        attachments: ["image"],
        mentions: [],
      });
    }
  });
  it("clears an accepted steering draft only when the entire submitted draft still matches", async () => {
    const api = fake();
    const store = new ComposerDraftStore("chat", api);
    await Promise.resolve();
    store.update({ text: "first", mentions: ["first.rs"] });
    const sent = store.input();
    store.update({ text: "next", mentions: ["first.rs", "second.rs"] });
    store.consume(sent, true);
    expect(store.input()).toEqual({
      text: "next",
      attachments: [],
      mentions: ["first.rs", "second.rs"],
    });
    store.consume(store.input(), true);
    expect(store.input()).toEqual({ text: "", attachments: [], mentions: [] });
    await store.flush();
  });

  it("reuses a draft when its chat is reopened and flushes after the view leaves", async () => {
    const api = fake();
    const store = composerDraft("chat", api);
    await Promise.resolve();
    const close = store.subscribe(() => {});
    store.update({ text: "unsent new work", mentions: ["src/main.rs"] });
    close();
    await store.flush();
    expect(composerDraft("chat", api)).toBe(store);
    expect(api.saveDraft).toHaveBeenLastCalledWith("chat", {
      text: "unsent new work",
      attachments: [],
      mentions: ["src/main.rs"],
    });
  });

  it("serializes saves and does not replace a newer edit with an older write", async () => {
    const api = fake();
    let release: () => void = () => {};
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    api.saveDraft = vi
      .fn()
      .mockImplementationOnce(() => pending)
      .mockResolvedValue(undefined);
    const store = new ComposerDraftStore("chat", api);
    await Promise.resolve();
    store.update({ text: "first" });
    const saving = store.flush();
    store.update({ text: "second" });
    expect(api.saveDraft).toHaveBeenCalledTimes(1);
    release();
    await saving;
    expect(api.saveDraft).toHaveBeenCalledTimes(2);
    expect(api.saveDraft).toHaveBeenLastCalledWith("chat", {
      text: "second",
      attachments: [],
      mentions: [],
    });
    await store.flush();
  });

  it("clears only sent context and preserves text entered while sending", async () => {
    const api = fake();
    const store = new ComposerDraftStore("chat", api);
    await Promise.resolve();
    store.update({ text: "send this", mentions: ["first.rs"] });
    const sent = store.input();
    store.update({ text: "next message", mentions: ["first.rs", "second.rs"] });
    store.consume(sent);
    await store.flush();
    expect(store.input()).toEqual({
      text: "next message",
      attachments: [],
      mentions: ["second.rs"],
    });
  });

  it("retains an unsaved draft for retry and refuses to overwrite a draft that failed to load", async () => {
    const api = fake();
    api.saveDraft = vi
      .fn()
      .mockRejectedValueOnce(new Error("disk full"))
      .mockResolvedValue(undefined);
    const store = new ComposerDraftStore("chat", api);
    await Promise.resolve();
    store.update({ text: "keep me" });
    await store.flush();
    expect(store.getSnapshot().error).toContain("disk full");
    expect(store.input().text).toBe("keep me");
    await store.flush();
    expect(store.getSnapshot().error).toBeNull();
    const broken = fake();
    broken.draft = vi.fn(async () => {
      throw new Error("unavailable");
    });
    const blocked = new ComposerDraftStore("other", broken);
    await Promise.resolve();
    blocked.update({ text: "do not overwrite" });
    await blocked.flush();
    expect(blocked.getSnapshot().ready).toBe(false);
    expect(broken.saveDraft).not.toHaveBeenCalled();
  });
});

describe("what is typed for a chat with no message box yet", () => {
  const letter = (more: string) => (text: string) => text + more;
  const back = (text: string) => text.slice(0, -1);
  const texts = (api: ComposerTransport) =>
    vi.mocked(api.saveDraft).mock.calls.map(([, input]) => input.text);

  it("stands behind its draft, whether that was there already or not, and is saved", async () => {
    const api = fake();
    const store = new ComposerDraftStore("chat", api);
    for (const key of [letter(" a"), letter("b"), back]) store.type(key);
    expect(store.getSnapshot()).toMatchObject({ text: "", ready: false });
    await store.load();
    expect(store.getSnapshot()).toMatchObject({ text: "saved a", ready: true });
    store.type(letter("c"));
    expect(store.input().text).toBe("saved ac");
    await store.flush();
    expect(texts(api)).toEqual(["saved ac"]);
  });

  it("saves nothing that leaves the draft as it was", async () => {
    const api = fake();
    const store = new ComposerDraftStore("chat", api);
    for (const key of [letter("a"), back]) store.type(key);
    await store.load();
    store.type((text) => text);
    await store.flush();
    expect(store.input().text).toBe("saved");
    expect(api.saveDraft).not.toHaveBeenCalled();
  });

  it("comes under a first message that could not be sent", async () => {
    const store = new ComposerDraftStore("chat", fake());
    store.recoverFirst("first", []);
    store.type(letter(" and"));
    await store.load();
    expect(store.input().text).toBe("first\n\nsaved and");
    await store.flush();
  });

  it("waits for a draft that could not be read, however many others open meanwhile", async () => {
    const api = fake();
    const read = api.draft;
    api.draft = vi.fn(async () => {
      throw new Error("in use");
    });
    const store = composerDraft("slow", api);
    store.type(letter("!"));
    await store.load();
    expect(store.getSnapshot()).toMatchObject({ ready: false, text: "" });
    api.draft = read;
    for (let other = 0; other < 70; other += 1) await composerDraft(`other-${other}`, api).load();
    expect(composerDraft("slow", api)).toBe(store);
    await store.load();
    expect(store.getSnapshot()).toMatchObject({ ready: true, text: "saved!", error: null });
    await store.flush();
  });
});

it("keeps selections out of text and restores them across a draft reload", async () => {
  const api = fake();
  const store = new ComposerDraftStore("chat", api);
  await Promise.resolve();
  const first = {
    label: "Save · Button",
    note: "Make it bigger",
    details: "HTML: <button>Save</button>",
    image: "picture",
  };
  const second = { label: "Cancel · Button", details: "Selector: .cancel", image: null };
  store.addAnnotation(first);
  store.addAnnotation(second);
  const sent = store.input();
  expect(sent.text).toBe("saved");
  expect(sent.attachments).toEqual([]);
  await store.flush();
  expect(api.saveDraft).toHaveBeenCalledWith("chat", sent);
  api.draft = async () => ({ input: structuredClone(sent), files: [] });
  const restored = new ComposerDraftStore("chat", api);
  await Promise.resolve();
  expect(restored.input().annotations).toEqual([first, second]);
  restored.update({ annotations: restored.getSnapshot().annotations.slice(1) });
  expect(restored.input().text).toBe("saved");
  const submitted = restored.input();
  restored.addAnnotation({ ...first, note: "Also here" });
  restored.consume(submitted);
  expect(restored.input().annotations).toEqual([{ ...first, note: "Also here" }]);
  expect(restored.input().text).toBe("");
  await restored.flush();
});

it("preserves a failed issue send in the draft and consumes only the sent selection", async () => {
  const issue = { source: "github", key: "fixture/ui#12", title: "Read the test" };
  const store = new ComposerDraftStore(undefined, undefined);
  store.recoverFirst("Review only", [], [issue]);
  expect(store.input()).toEqual({
    text: "Review only",
    attachments: [],
    mentions: [],
    issues: [issue],
  });
  const sent = store.input();
  const later = { ...issue, key: "fixture/ui#14" };
  store.update({ issues: [issue, later] });
  store.consume(sent);
  expect(store.input().issues).toEqual([later]);
});
