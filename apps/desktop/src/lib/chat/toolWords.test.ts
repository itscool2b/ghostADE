import { describe, expect, it } from "vitest";
import type { ToolKind } from "../../bindings";
import { type GroupedTool, groupResult, parseTitle, toolPhrase, toolsSummary } from "./toolWords";
import type { ToolDisplayStatus } from "./transcript";

const tools = (...entries: [ToolKind, ToolDisplayStatus][]): GroupedTool[] =>
  entries.map(([toolKind, display]) => ({ toolKind, display }));

describe("a call's line", () => {
  it("says its verb in the tense of its state", () => {
    const read = (display: ToolDisplayStatus) => toolPhrase("Read main.rs", "read", display);
    expect(read("in_progress")).toEqual({ verb: "Reading", object: "main.rs", literal: true });
    expect(read("completed")).toEqual({ verb: "Read", object: "main.rs", literal: true });
    expect(read("pending").verb).toBe("Read");
    const search = (display: ToolDisplayStatus) =>
      toolPhrase("Search for useState", "search", display);
    expect(search("in_progress")).toEqual({
      verb: "Searching for",
      object: "useState",
      literal: true,
    });
    expect(search("completed").verb).toBe("Searched for");
    // Failed and stopped calls keep the agent's own words beside their status.
    expect(search("failed").verb).toBe("Search for");
    expect(search("stopped").verb).toBe("Search for");
    expect(toolPhrase("Write todo.md", "edit", "completed").verb).toBe("Wrote");
    expect(toolPhrase("Find **/*.tsx", "search", "completed").verb).toBe("Found");
    expect(toolPhrase("Ask 2 questions", "other", "completed").verb).toBe("Asked");
    expect(toolPhrase("Ask 2 questions", "other", "in_progress").verb).toBe("Asking");
  });

  it("sets code in mono and words in sans", () => {
    // A pattern is code even with a space in it; a web query is words.
    expect(toolPhrase("Search for foo bar", "search", "completed").literal).toBe(true);
    expect(toolPhrase("Search the web for tauri effects", "fetch", "completed")).toEqual({
      verb: "Searched the web for",
      object: "tauri effects",
      literal: false,
    });
    expect(toolPhrase("List the project files", "execute", "completed")).toEqual({
      verb: "Listed",
      object: "the project files",
      literal: false,
    });
    expect(toolPhrase("Run cargo test", "execute", "in_progress")).toEqual({
      verb: "Running",
      object: "cargo test",
      literal: true,
    });
    expect(toolPhrase("Run the layout checks", "execute", "completed").literal).toBe(false);
    expect(toolPhrase("Update the to-do list", "other", "completed")).toEqual({
      verb: "Updated",
      object: "the to-do list",
      literal: false,
    });
  });

  it("reads a bare command with Run, Running or Ran", () => {
    expect(toolPhrase("pnpm test -- sidebar", "execute", "pending")).toEqual({
      verb: "Run",
      object: "pnpm test -- sidebar",
      literal: true,
    });
    expect(toolPhrase("ls", "execute", "in_progress").verb).toBe("Running");
    expect(toolPhrase("`git status`", "execute", "completed")).toEqual({
      verb: "Ran",
      object: "git status",
      literal: true,
    });
    expect(toolPhrase("`echo \\`date\\``", "execute", "completed").object).toBe("echo `date`");
  });

  it("knows a command by how it starts, PowerShell's too", () => {
    const ran = (title: string) => toolPhrase(title, "execute", "completed");
    for (const command of [
      "Get-ChildItem -Recurse -Filter *.snap |",
      "Get-Date",
      "$env:CI = 1",
      "& .\\build.ps1",
      "FOO=bar make",
      "C:\\tools\\rg.exe TODO",
      '"C:\\Program Files\\Git\\bin\\git.exe" status',
      '"./my scripts/check.sh"',
    ])
      expect(ran(command)).toEqual({ verb: "Ran", object: command, literal: true });
    for (const words of [
      "Type-check the app",
      "E-Mail the team",
      "Re-Run the tests",
      "Sidebar tests",
      '"Save" stays pressed',
      "C: is full",
      "I'll look",
      "A = B",
    ])
      expect(ran(words)).toEqual({ verb: null, object: words, literal: false });
  });

  it("keeps a title without a verb as it is", () => {
    expect(toolPhrase("Tool", "other", "in_progress")).toEqual({
      verb: null,
      object: "Tool",
      literal: false,
    });
    // A tool name alone, while Claude streams its input, is not inflected.
    expect(toolPhrase("Grep", "search", "in_progress")).toEqual({
      verb: null,
      object: "Grep",
      literal: false,
    });
    expect(toolPhrase("mcp__github__create_issue", "other", "completed").verb).toBeNull();
    expect(toolPhrase("write_file: aura-perm.txt", "edit", "completed")).toEqual({
      verb: "write_file",
      object: "aura-perm.txt",
      literal: true,
    });
    expect(parseTitle("Search the web for x", "fetch")).toEqual({
      verb: "Search",
      particle: "the web for",
      object: "x",
      command: false,
    });
  });
});

describe("a stretch of calls", () => {
  it("reads as one sentence of counts, kinds in the order they came", () => {
    expect(
      toolsSummary(
        tools(
          ["read", "completed"],
          ["search", "completed"],
          ["read", "completed"],
          ["execute", "completed"],
          ["read", "completed"],
        ),
      ),
    ).toBe("Read 3 files, searched for 1 pattern and ran 1 command");
    expect(toolsSummary(tools(["edit", "completed"], ["edit", "failed"]))).toBe("Edited 2 files");
    expect(toolsSummary(tools(["fetch", "completed"], ["other", "completed"]))).toBe(
      "Browsed 1 page and used 1 tool",
    );
    expect(toolsSummary(tools(["switch_mode", "completed"], ["switch_mode", "completed"]))).toBe(
      "Changed mode 2 times",
    );
  });

  it("counts what Claude Code does for itself as what it is", () => {
    const call = (toolKind: ToolKind, toolName: string, title: string): GroupedTool => ({
      toolKind,
      display: "completed",
      toolName,
      title,
    });
    const plan = call("edit", "Write", "Write the plan");
    const search = call("search", "ToolSearch", "Load a tool");
    expect(toolsSummary([plan, search])).toBe("Wrote the plan and looked up tools");
    expect(toolsSummary([plan, call("edit", "Edit", "Edit the plan")])).toBe(
      "Wrote the plan 2 times",
    );
    // Beside what it did to the folder, which is counted as before.
    const work = [call("edit", "Edit", "Edit a.ts"), call("search", "Grep", "Search for a")];
    expect(toolsSummary([search, plan, ...work, search])).toBe(
      "Looked up tools 2 times, wrote the plan, edited 1 file and searched for 1 pattern",
    );
    // A plan of the project's own is a file, and reading Claude's is no writing it.
    expect(
      toolsSummary([
        call("edit", "Write", "Write plan.md"),
        call("read", "Read", "Read the plan"),
        call("edit", "write_file", "Write the plan"),
      ]),
    ).toBe("Edited 2 files and read 1 file");
    expect(toolsSummary([plan, { ...search, display: "pending" }])).toBe(
      "Writing the plan and looking up tools",
    );
  });

  it("is in the progressive while any call runs", () => {
    expect(toolsSummary(tools(["read", "completed"], ["read", "in_progress"]))).toBe(
      "Reading 2 files",
    );
    expect(toolsSummary(tools(["search", "completed"], ["execute", "pending"]))).toBe(
      "Searching for 1 pattern and running 1 command",
    );
  });

  it("shows failures and stops at its end and keeps the rest for screen readers", () => {
    expect(groupResult(tools(["read", "completed"], ["read", "failed"]))).toEqual({
      text: "1 failed",
      tone: "failed",
    });
    expect(groupResult(tools(["execute", "failed"]))).toEqual({ text: "Failed", tone: "failed" });
    expect(groupResult(tools(["execute", "stopped"], ["read", "stopped"]))).toEqual({
      text: "2 stopped",
      tone: "stopped",
    });
    expect(groupResult(tools(["read", "in_progress"]))).toEqual({
      text: "Running",
      tone: "quiet",
    });
    expect(groupResult(tools(["read", "completed"]))).toEqual({ text: "Done", tone: "quiet" });
  });

  it("says what the person declined, after what failed and before what was stopped", () => {
    expect(groupResult(tools(["edit", "declined"]))).toEqual({
      text: "Declined",
      tone: "declined",
    });
    expect(groupResult(tools(["edit", "declined"], ["read", "stopped"]))).toEqual({
      text: "1 declined",
      tone: "declined",
    });
    expect(groupResult(tools(["edit", "declined"], ["read", "failed"]))).toEqual({
      text: "1 failed",
      tone: "failed",
    });
  });
});
