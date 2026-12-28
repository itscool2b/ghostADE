import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ComposerDraft } from "../../bindings";
import { chatInterfaces } from "../chatInterface";
import type { ComposerTransport } from "../composer";
import { composerDraft } from "../composerDraft";
import type { GameStore } from "../game";
import { knownRun, type WorktreeRunApi } from "../worktreeRun";
import { AHEAD_MS, MADE_MS, openAhead } from "./ahead";
import { attachResult, FakeTransport, historyPage, OK_STORAGE } from "./testing";

const CHAT = "c1";

/** A message box whose saved draft comes when the test says so. */
function drafts() {
  const answers: ((draft: ComposerDraft) => void)[] = [];
  const composer = {
    draft: () => new Promise<ComposerDraft>((resolve) => answers.push(resolve)),
    saveDraft: () => Promise.resolve(null),
  } as unknown as ComposerTransport;
  const answer = (text: string) => {
    for (const given of answers.splice(0))
      given({ input: { text, attachments: [], mentions: [] }, files: [] });
  };
  return { composer, answers, answer };
}

describe("a chat opened ahead of its view", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  /** Whether `work` has settled by now. */
  const settled = async (work: Promise<unknown>) => {
    let done = false;
    void work.then(() => {
      done = true;
    });
    await vi.advanceTimersByTimeAsync(0);
    return done;
  };

  it("is there once it is joined and its draft is read, and is joined once", async () => {
    const { composer, answers, answer } = drafts();
    const fake = Object.assign(new FakeTransport(), { composer });
    const { store, ready } = openAhead(CHAT, fake, OK_STORAGE);
    expect(fake.attaches).toHaveLength(1);
    expect(answers).toHaveLength(1);
    fake.lastAttach().resolve(attachResult(CHAT, 0, historyPage(CHAT, [])));
    expect(await settled(ready)).toBe(false);
    answer("half a thought");
    expect(await settled(ready)).toBe(true);

    expect(store.getSnapshot()).toMatchObject({ phase: "live", storage: OK_STORAGE });
    // Its message box finds the draft there, and does not ask for it again.
    expect(composerDraft(CHAT, composer).getSnapshot()).toMatchObject({
      ready: true,
      text: "half a thought",
    });
    expect(answers).toHaveLength(0);
    // The view opens it as it opens any other, and says what it knows of the storage.
    await store.open();
    store.storageChanged(OK_STORAGE);
    expect(fake.attaches).toHaveLength(1);
    store.close();
    expect(fake.callsOf("detach")).toEqual([["sub-c1-0"]]);
    // Closed and opened again (React's StrictMode does it to every view), it joins again.
    void store.open();
    expect(fake.attaches).toHaveLength(2);
  });

  it("has what its header offers asked for before the rest, and waits for none of it", async () => {
    const asked: string[] = [];
    const say = (what: string) => () => {
      asked.push(what);
      return new Promise<never>(() => {});
    };
    const fake = Object.assign(new FakeTransport(), {
      game: { look: say("game") } as unknown as GameStore,
      run: { info: say("run") } as unknown as WorktreeRunApi,
      composer: { draft: say("draft") } as unknown as ComposerTransport,
    });
    const attach = fake.attach.bind(fake);
    vi.spyOn(fake, "attach").mockImplementation((...given) => {
      asked.push("join");
      return attach(...given);
    });
    const { store, ready } = openAhead(CHAT, fake, null);
    expect(asked).toEqual(["game", "run", "join", "draft"]);
    fake.lastAttach().resolve(attachResult(CHAT, 0, historyPage(CHAT, [])));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.getSnapshot().phase).toBe("live");
    await vi.advanceTimersByTimeAsync(AHEAD_MS);
    expect(await settled(ready)).toBe(true);
    store.close();

    // The view of an agent's own terminal has no Game, so nobody looks for one there.
    asked.length = 0;
    vi.spyOn(chatInterfaces, "of").mockReturnValue("terminal");
    openAhead(CHAT, fake, null).store.close();
    expect(asked).not.toContain("game");
    vi.restoreAllMocks();
    expect(knownRun(fake.run, CHAT)).toBeNull();
  });

  it("does not wait for a chat that takes long, which goes on opening", async () => {
    const fake = new FakeTransport();
    for (const ms of [undefined, MADE_MS]) {
      const { store, ready } = openAhead(CHAT, fake, null, ms);
      await vi.advanceTimersByTimeAsync((ms ?? AHEAD_MS) - 1);
      expect(await settled(ready)).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      expect(await settled(ready)).toBe(true);
      expect(store.getSnapshot()).toMatchObject({ phase: "attaching", chat: null });
      fake.lastAttach().resolve(attachResult(CHAT, 0, historyPage(CHAT, [])));
      await vi.advanceTimersByTimeAsync(0);
      expect(store.getSnapshot().phase).toBe("live");
      store.close();
    }
  });

  it("is there with its reason when it cannot be joined, and is not tried again for that", async () => {
    const fake = new FakeTransport();
    const { store, ready } = openAhead(CHAT, fake, OK_STORAGE);
    fake.lastAttach().reject(new Error("no such chat"));
    await ready;
    expect(store.getSnapshot()).toMatchObject({ phase: "failed", attachError: "no such chat" });
    store.storageChanged(OK_STORAGE);
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.attaches).toHaveLength(1);
  });

  it("is let go at any moment, and joins nothing that is answered later", async () => {
    const fake = new FakeTransport();
    const { store } = openAhead(CHAT, fake, OK_STORAGE);
    store.close();
    expect(fake.callsOf("detach")).toEqual([]);
    fake.lastAttach().resolve(attachResult(CHAT, 0, historyPage(CHAT, [])));
    await vi.advanceTimersByTimeAsync(0);
    expect(fake.callsOf("detach")).toEqual([["sub-c1-0"]]);
    expect(store.getSnapshot()).toMatchObject({ phase: "attaching", chat: null });
  });
});
