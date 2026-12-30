import { describe, expect, it, vi } from "vitest";
import type { ChatSummary, WorkspaceSnapshot } from "../bindings";
import { chatSummary } from "./chat/testing";
import { chatLists, deletionDate, type WorkspaceApi, WorkspaceStore } from "./workspace";

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}

const snapshotOf = (name: string) =>
  ({ projects: [{ id: name }], chats: [] }) as unknown as WorkspaceSnapshot;

describe("archive deadlines", () => {
  it("only shows a deadline for automatic archives and uses the latest activity", () => {
    const entry = {
      chat: { updated_at: 10 },
      archived: true,
      auto_archived_at: 2,
      pinned: false,
    } as WorkspaceSnapshot["chats"][number];
    expect(deletionDate(entry, 30)?.getTime()).toBe(10 + 30 * 86_400_000);
    expect(deletionDate({ ...entry, pinned: true }, 30)).toBeNull();
    expect(deletionDate({ ...entry, archived: false }, 30)).toBeNull();
    expect(deletionDate({ ...entry, auto_archived_at: undefined }, 30)).toBeNull();
    expect(deletionDate(entry, 0)).toBeNull();
    expect(deletionDate(undefined, 30)).toBeNull();
  });
});

describe("the sidebar's lists", () => {
  const until = (at: number | null) => ({ snoozed: { set_at: 1, until: at } });
  const entry = (id: string, extra: Partial<ChatSummary> = {}, archived = false) => ({
    chat: chatSummary(id, extra),
    archived,
  });
  const ids = (lists: ReturnType<typeof chatLists>) => ({
    chats: lists.chats.map((chat) => chat.id),
    snoozed: lists.snoozed.map((chat) => chat.id),
    archived: lists.archived.map((chat) => chat.id),
  });

  it("puts every chat into exactly one, in the workspace's order", () => {
    const entries = [entry("a"), entry("old", {}, true), entry("b", until(5)), entry("c")];
    expect(ids(chatLists(entries, new Map()))).toEqual({
      chats: ["a", "c"],
      snoozed: ["b"],
      archived: ["old"],
    });
    expect(ids(chatLists([], new Map()))).toEqual({ chats: [], snoozed: [], archived: [] });
  });

  it("puts what comes back first on top of the snoozed chats, and what waits for no time last", () => {
    const entries = [
      entry("whenever", until(null)),
      entry("later", until(9)),
      entry("sooner", until(5)),
      entry("whenever too", until(null)),
    ];
    expect(ids(chatLists(entries, new Map())).snoozed).toEqual([
      "sooner",
      "later",
      "whenever",
      "whenever too",
    ]);
  });

  it("goes by what a chat is now, and not by what the workspace read last", () => {
    const entries = [entry("back", until(5)), entry("aside"), entry("away", until(5), true)];
    const live = new Map([
      ["back", chatSummary("back", { title: "As it is now" })],
      ["aside", chatSummary("aside", until(5))],
    ]);
    const lists = chatLists(entries, live);
    // The archive is where a chat is put away for good: nothing in it is only set aside.
    expect(ids(lists)).toEqual({ chats: ["back"], snoozed: ["aside"], archived: ["away"] });
    expect(lists.chats[0]?.title).toBe("As it is now");
  });
});

describe("workspace operations", () => {
  it("reveals a local creation only after it appears in a snapshot", async () => {
    const request = {
      project: { name: "Zulu", color: null, default_agent: null, default_model: null },
      folder: "/work/zulu",
    };
    const snapshot = vi.fn(async () => snapshotOf("new"));
    const createProject = vi.fn(async () => ({ id: "new" }));
    const store = new WorkspaceStore({ snapshot, createProject } as unknown as WorkspaceApi);
    await store.refresh();
    expect(store.getSnapshot().createdProjectId).toBeNull();
    createProject.mockRejectedValueOnce(new Error("Folder unavailable"));
    const failed = await store.perform(() => store.createProject(request));
    expect(failed.ok).toBe(false);
    expect(store.getSnapshot().createdProjectId).toBeNull();
    snapshot.mockResolvedValueOnce(snapshotOf("older"));
    await store.perform(() => store.createProject(request));
    expect(store.getSnapshot().createdProjectId).toBeNull();
    await store.refresh();
    expect(store.getSnapshot().createdProjectId).toBe("new");
  });

  it("shows a chat's folder that became a project as one just made", async () => {
    const store = new WorkspaceStore({
      snapshot: async () => snapshotOf("made"),
    } as unknown as WorkspaceApi);
    await store.refresh();
    expect(store.getSnapshot().createdProjectId).toBeNull();
    await store.perform(async () => store.reveal("made"));
    expect(store.getSnapshot().createdProjectId).toBe("made");
  });

  it("shows the workspace kept from the last launch until the first read answers", async () => {
    const read = deferred<WorkspaceSnapshot>();
    const store = new WorkspaceStore({ snapshot: () => read.promise } as unknown as WorkspaceApi);
    store.hydrate(snapshotOf("kept"));
    expect(store.getSnapshot()).toMatchObject({ data: snapshotOf("kept"), cached: true });
    const reading = store.refresh();
    expect(store.getSnapshot().cached).toBe(true);
    read.resolve(snapshotOf("read"));
    await reading;
    expect(store.getSnapshot()).toMatchObject({ data: snapshotOf("read"), cached: false });
    // What was kept never replaces what was read.
    store.hydrate(snapshotOf("stale"));
    expect(store.getSnapshot()).toMatchObject({ data: snapshotOf("read"), cached: false });
  });

  it("runs two operations at once, each with its own result or error", async () => {
    const snapshot = vi.fn(async () => snapshotOf("after"));
    const store = new WorkspaceStore({ snapshot } as unknown as WorkspaceApi);
    const first = deferred<string>();
    const second = deferred<string>();
    const started: string[] = [];
    const creating = store.perform(() => {
      started.push("create");
      return first.promise;
    });
    const stopping = store.perform(() => {
      started.push("stop");
      return second.promise;
    });
    // The second did not wait for the first, and was not dropped.
    expect(started).toEqual(["create", "stop"]);
    expect(store.getSnapshot().pending).toBe(2);
    second.reject(new Error("The folder is busy."));
    expect(await stopping).toEqual({ ok: false, error: "The folder is busy." });
    // One caller's failure is its own: the workspace itself read fine.
    expect(store.getSnapshot().error).toBeNull();
    expect(store.getSnapshot().pending).toBe(1);
    first.resolve("made");
    expect(await creating).toEqual({ ok: true, value: "made" });
    expect(store.getSnapshot().pending).toBe(0);
    expect(store.getSnapshot().data).toEqual(snapshotOf("after"));
  });

  it("answers an operation only after a read that shows its change, when a later read overtook its own", async () => {
    const reads = [deferred<WorkspaceSnapshot>(), deferred<WorkspaceSnapshot>()];
    let next = 0;
    const snapshot = vi.fn(() => reads[next++]?.promise ?? Promise.resolve(snapshotOf("late")));
    const store = new WorkspaceStore({ snapshot } as unknown as WorkspaceApi);
    let answered = false;
    const made = store
      .perform(async () => "made")
      .then((outcome) => {
        answered = true;
        return outcome;
      });
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(1));
    // Another screen reads meanwhile: the operation's own read is superseded.
    const later = store.refresh();
    reads[0]?.resolve(snapshotOf("stale"));
    await Promise.resolve();
    await Promise.resolve();
    expect(answered).toBe(false);
    reads[1]?.resolve(snapshotOf("fresh"));
    await later;
    expect(await made).toEqual({ ok: true, value: "made" });
    expect(store.getSnapshot().data).toEqual(snapshotOf("fresh"));
  });
});
