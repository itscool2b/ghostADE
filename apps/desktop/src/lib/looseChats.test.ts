import { describe, expect, it } from "vitest";
import type { ProjectFolder, WorkspaceSnapshot } from "../bindings";
import { LastPlace, LOOSE, looseActs, looseChatItems, startingAccess } from "./looseChats";
import { isLoose, listedProjects } from "./workspace";

function memory(broken = false) {
  const kept = new Map<string, string>();
  const use = <T>(answer: T): T => {
    if (broken) throw new Error("blocked");
    return answer;
  };
  return {
    kept,
    getItem: (key: string) => use(kept.get(key) ?? null),
    setItem: (key: string, value: string) => use(void kept.set(key, value)),
    removeItem: (key: string) => use(void kept.delete(key)),
  };
}

describe("where New chat opens", () => {
  it("is without a folder the first time, then where the last chat went, a profile at a time", () => {
    const storage = memory();
    const place = new LastPlace(storage);
    expect(place.of("local")).toBe(LOOSE);
    place.set("local", "folder-1");
    expect(place.of("local")).toBe("folder-1");
    expect(new LastPlace(storage).of("local")).toBe("folder-1");
    expect(place.of("work")).toBe(LOOSE);
    place.set("local", LOOSE);
    expect(place.of("local")).toBe(LOOSE);
    expect(storage.kept.size).toBe(0);
  });

  it("is in a project that was just added", () => {
    const place = new LastPlace(memory());
    place.added("local", { folders: [{ id: "a" }, { id: "b" }] as ProjectFolder[] });
    expect(place.of("local")).toBe("a");
    // One without a folder, all of its own removed, says nothing about where to work.
    place.added("local", { folders: [] });
    expect(place.of("local")).toBe("a");
  });

  it("is without a folder where nothing can be kept", () => {
    for (const storage of [null, memory(true)]) {
      const place = new LastPlace(storage);
      place.set("local", "folder-1");
      expect(place.of("local")).toBe(LOOSE);
    }
  });
});

describe("the access a chat starts on", () => {
  it("allows edits without a folder until the person chose a level for new chats", () => {
    const never = { default_autonomy: "full_auto", default_autonomy_chosen: false } as const;
    expect(startingAccess(never, true)).toBe("auto_edit");
    expect(startingAccess(never, false)).toBe("full_auto");
    for (const level of ["ask", "auto_edit", "full_auto"] as const) {
      const chosen = { default_autonomy: level, default_autonomy_chosen: true };
      expect(startingAccess(chosen, true)).toBe(level);
      expect(startingAccess(chosen, false)).toBe(level);
    }
  });
});

describe("what a chat without a folder can become", () => {
  it("offers a move only while there is a project to move to", () => {
    expect(looseActs(0).map((entry) => entry.act)).toEqual(["project", "files"]);
    expect(looseActs(2).map((entry) => entry.act)).toEqual(["move", "project", "files"]);
  });

  it("has them in its row's menu, then what every chat has, then deleting it after a line", () => {
    const asked: string[] = [];
    const items = looseChatItems(
      1,
      (what) => asked.push(what),
      () => asked.push("options"),
    );
    expect(items.map((item) => (item.separator ? "-" : item.label))).toEqual([
      "Move to a project…",
      "Make it a project…",
      "Show its files",
      "Chat options…",
      "-",
      "Delete chat…",
    ]);
    for (const item of items) item.onSelect?.();
    expect(asked).toEqual(["move", "project", "files", "options", "delete"]);
    expect(items.at(-1)?.danger).toBe(true);
    // Without a dialog of options there is no entry that opens nothing.
    expect(looseChatItems(1, () => {}).map((item) => item.label)).not.toContain("Chat options…");
  });
});

describe("the project around a chat without a folder", () => {
  it("is in no list of projects, and its chat is told by its mark", () => {
    const workspace = {
      projects: [{ id: "own", loose: true }, { id: "shop" }, { id: "old", loose: false }],
      chats: [],
    } as unknown as WorkspaceSnapshot;
    expect(listedProjects(workspace).map((project) => project.id)).toEqual(["shop", "old"]);
    expect(listedProjects(null)).toEqual([]);
    expect(isLoose({ marks: { loose: true } })).toBe(true);
    for (const entry of [{}, { marks: {} }, { marks: { loose: false } }, null, undefined])
      expect(isLoose(entry)).toBe(false);
  });

  it("leaves the list itself alone where there is none, so nothing that holds it draws again", () => {
    const projects = [{ id: "shop" }];
    const workspace = { projects } as unknown as WorkspaceSnapshot;
    expect(listedProjects(workspace)).toBe(projects);
    expect(listedProjects(undefined)).toBe(listedProjects(null));
  });
});
