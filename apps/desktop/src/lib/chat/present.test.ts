import { describe, expect, it } from "vitest";
import type { ConfigOption, PermissionOption, UiAnswer, UiField, UiPrompt } from "../../bindings";
import {
  authCommandText,
  contextLabel,
  costLabel,
  errorActions,
  folderStateLabel,
  isStartFailure,
  levelName,
  levelShortName,
  matchingCommands,
  minutesLabel,
  orderedOptions,
  pendingLabel,
  permissionResolutionLabel,
  settledQuestion,
  shortAgo,
  slashQuery,
  statusMore,
  statusWord,
  tokensLabel,
} from "./present";

const OPTIONS: PermissionOption[] = [
  { option_id: "allow", kind: "allow_once", label: "Allow once" },
  { option_id: "always", kind: "allow_always", label: "Always allow" },
  { option_id: "reject", kind: "reject_once", label: "Reject" },
];

describe("resolved cards", () => {
  it("say who closed them, or the choice the user made", () => {
    const label = (
      by: Parameters<typeof permissionResolutionLabel>[0]["by"],
      optionId: string | null,
    ) =>
      permissionResolutionLabel(
        {
          decision:
            optionId === null ? { type: "cancelled" } : { type: "selected", option_id: optionId },
          by,
        },
        OPTIONS,
      );
    expect(label("user", "reject")).toBe("You chose: Reject");
    expect(label("user", null)).toBe("Dismissed");
    expect(label("auto", "allow")).toBe("Auto-approved: Allow once");
    expect(label("agent", null)).toBe("Withdrawn by the agent");
    expect(label("turn", null)).toBe("Closed when the turn ended");
    expect(label("system", null)).toBe("Closed when the agent stopped");
    expect(label("other", null)).toBe("Closed");
    expect(label("user", "unknown-option")).toBe("You chose: unknown-option");
    // An answer reads as its button did.
    const options = [{ ...OPTIONS[0], label: "Allow \u202eit" } as PermissionOption];
    const decision = { type: "selected" as const, option_id: "allow" };
    expect(permissionResolutionLabel({ decision, by: "user" }, options)).toBe(
      "You chose: Allow <U+202E>it",
    );
  });
});

describe("a question that no longer waits", () => {
  const select: UiPrompt = { type: "select", message: "Which?", options: ["Red", "Green"] };
  const confirm: UiPrompt = { type: "confirm", message: "Sure?" };
  const questions: UiPrompt = {
    type: "questions",
    message: "Claude needs your input",
    questions: [
      {
        id: "q0",
        header: "Color",
        question: "Which color?",
        options: [
          { label: "Red", description: "" },
          { label: "Green", description: "" },
        ],
        multi_select: false,
        allow_free_text: true,
      },
      {
        id: "q1",
        header: "Sizes",
        question: "",
        options: [
          { label: "Small", description: "" },
          { label: "Large", description: "" },
        ],
        multi_select: true,
        allow_free_text: true,
      },
    ],
  };
  const field = (id: string, kind: UiField["kind"]): UiField => ({
    id,
    label: `The ${id}`,
    description: null,
    required: false,
    kind,
  });
  const form: UiPrompt = {
    type: "form",
    message: "Where to deploy?",
    source: "ships",
    fields: [
      field("name", {
        type: "text",
        format: null,
        min_length: null,
        max_length: null,
        default: null,
      }),
      field("count", {
        type: "number",
        integer: true,
        minimum: null,
        maximum: null,
        default: null,
      }),
      field("dry", { type: "boolean", default: null }),
      field("places", {
        type: "choice",
        options: ["Home", "Away"],
        multiple: true,
        min_items: null,
        max_items: null,
        default: [],
      }),
    ],
  };
  const link: UiPrompt = {
    type: "link",
    message: "Finish signing in.",
    source: "ships",
    url: "https://ships.example.com/in",
  };
  const by = (prompt: UiPrompt, answer: UiAnswer | null) =>
    settledQuestion(prompt, { answer, by: "user" });

  it("says what was answered, then what was asked", () => {
    expect(by(select, { type: "select", index: 1 })).toEqual({
      words: "You answered: Green",
      title: "Which?",
      over: null,
      source: null,
      address: null,
      rows: [{ asked: "Which?", answer: "Green" }],
    });
    expect(by(select, { type: "select", index: 5 }).words).toBe("You answered: Choice 6");
    expect(by(confirm, { type: "confirm", yes: true }).words).toBe("You answered: Yes");
    expect(by(confirm, { type: "confirm", yes: false }).words).toBe("You answered: No");
    const input: UiPrompt = { type: "input", message: "Name?", placeholder: null };
    expect(by(input, { type: "input", text: "orbit" }).words).toBe("You answered: orbit");
  });

  it("names each part of several with the answer it got", () => {
    const answers = (sizes: number[], text: string | null): UiAnswer => ({
      type: "questions",
      // In any order: each is known by its id.
      answers: [
        { question_id: "q1", selected: sizes, text },
        { question_id: "q0", selected: [1], text: null },
      ],
    });
    expect(by(questions, answers([0, 1], "Huge"))).toEqual({
      words: "You answered: Green · Small, Large, Huge",
      // One without words of its own goes by its heading.
      title: "Which color? Sizes",
      over: null,
      source: null,
      address: null,
      rows: [
        { asked: "Which color?", answer: "Green" },
        { asked: "Sizes", answer: "Small, Large, Huge" },
      ],
    });
    expect(by(questions, answers([4], null)).rows[1]?.answer).toBe("Choice 5");
    expect(settledQuestion(questions, { answer: null, by: "agent" })).toMatchObject({
      words: "Withdrawn by the agent",
      rows: [
        { asked: "Which color?", answer: null },
        { asked: "Sizes", answer: null },
      ],
    });
    expect(settledQuestion({ ...questions, questions: [] }, null).title).toBe(
      "Claude needs your input",
    );
  });

  it("keeps an agent's own words over its questions, whose parts may be mere names", () => {
    const approve: UiPrompt = {
      type: "questions",
      message: "Approve the plan?",
      questions: [
        { ...(questions.type === "questions" && questions.questions[0]), question: "value" },
      ],
    } as UiPrompt;
    expect(
      by(approve, {
        type: "questions",
        answers: [{ question_id: "q0", selected: [1], text: null }],
      }),
    ).toMatchObject({
      words: "You answered: Green",
      title: "Approve the plan?",
      over: "Approve the plan?",
      rows: [{ asked: "value", answer: "Green" }],
    });
    // What a driver writes where the agent said nothing stands over nothing, nor does a blank
    // title (Cursor's), nor how many they are (Oh My Pi's until December 2026).
    const drivers = ["Claude", "Codex", "Cursor", "Oh My Pi"].map((it) => `${it} needs your input`);
    for (const message of [...drivers, "", " \n", "Answer 2 questions", "Answer 12 questions"])
      expect(by({ ...approve, message }, null)).toMatchObject({ title: "value", over: null });
    for (const message of ["Pi Pi needs your input", "Answer two questions", "Answer 2 questions."])
      expect(by({ ...approve, message }, null)).toMatchObject({ title: message, over: message });
  });

  it("says one question once, whichever way its agent sent it", () => {
    const one = (message: string, question: string, more = 0) =>
      by(
        {
          type: "questions",
          message,
          questions: [question, ...Array.from({ length: more }, () => "And?")].map((words, at) => ({
            id: at === 0 ? "value" : `q${at}`,
            header: "",
            question: words,
            options: [{ label: "Approve", description: "" }],
            multi_select: false,
            allow_free_text: false,
          })),
        },
        { type: "questions", answers: [{ question_id: "value", selected: [0], text: null }] },
      );
    const plan = "Approve the plan?\n\n1. The table";
    // The same words over it and in it, those and its short name, or only what its field goes by.
    for (const [question, asked] of [
      [plan, plan],
      [`${plan}\n\nPlan`, `${plan}\n\nPlan`],
      ["value", plan],
    ] as const)
      expect(one(plan, question)).toMatchObject({
        words: "You answered: Approve",
        title: asked,
        over: null,
        rows: [{ asked, answer: "Approve" }],
      });
    // A field's name is all there is where nothing else says anything.
    expect(one("Claude needs your input", "value")).toMatchObject({ title: "value", over: null });
    // Of several each has its own words, under what stands over them all.
    expect(one("value", "value", 1)).toMatchObject({
      title: "value",
      over: "value",
      rows: [{ asked: "value" }, { asked: "And?" }],
    });
    expect(one(plan, "value", 1)).toMatchObject({ over: plan, rows: [{ asked: "value" }, {}] });
  });

  it("says that nothing was sent where the answer was empty", () => {
    const input: UiPrompt = { type: "input", message: "Name?", placeholder: null };
    const empty = by(input, { type: "input", text: " \n" });
    expect(empty.words).toBe("You left it empty");
    expect(empty.rows).toEqual([{ asked: "Name?", answer: null }]);
    expect(settledQuestion(input, { answer: { type: "input", text: "" }, by: "auto" }).words).toBe(
      "Left empty",
    );
    // A part that was left empty is no part of what was answered.
    const values = [
      { id: "name", value: { type: "text" as const, text: "orbit" } },
      { id: "places", value: { type: "choices" as const, selected: [] } },
    ];
    const some = by(form, { type: "form", accept: true, values });
    expect(some.words).toBe("You answered: orbit");
    expect(some.rows.at(-1)).toEqual({ asked: "The places", answer: null });
    const blank = [{ id: "name", value: { type: "text" as const, text: "" } }];
    expect(by(form, { type: "form", accept: true, values: blank })).toMatchObject({
      words: "You left it empty",
      rows: [{ answer: null }, { answer: null }, { answer: null }, { answer: null }],
    });
    const answers = [
      { question_id: "q0", selected: [0], text: " " },
      { question_id: "q1", selected: [], text: "" },
    ];
    expect(by(questions, { type: "questions", answers })).toMatchObject({
      words: "You answered: Red",
      rows: [
        { asked: "Which color?", answer: "Red" },
        { asked: "Sizes", answer: null },
      ],
    });
  });

  it("reads a form field by field, under what it was for", () => {
    const sent = by(form, {
      type: "form",
      accept: true,
      values: [
        { id: "name", value: { type: "text", text: "orbit" } },
        { id: "count", value: { type: "number", number: 3 } },
        { id: "dry", value: { type: "boolean", value: false } },
        { id: "places", value: { type: "choices", selected: [1, 0] } },
      ],
    });
    expect(sent).toEqual({
      words: "You answered: orbit · 3 · No · Away, Home",
      title: "Where to deploy?",
      over: "Where to deploy?",
      source: "ships",
      address: null,
      rows: [
        { asked: "The name", answer: "orbit" },
        { asked: "The count", answer: "3" },
        { asked: "The dry", answer: "No" },
        { asked: "The places", answer: "Away, Home" },
      ],
    });
    // Sent with nothing filled in, and not sent at all.
    const none = by(form, { type: "form", accept: true, values: [] });
    expect(none.words).toBe("You left it empty");
    expect(none.rows.map((row) => row.answer)).toEqual([null, null, null, null]);
    const values = [{ id: "name", value: { type: "text" as const, text: "orbit" } }];
    const declined = by(form, { type: "form", accept: false, values });
    expect(declined.words).toBe("You declined");
    expect(declined.rows[0]?.answer).toBeNull();
    // A choice this copy does not know goes by its place.
    const far = [{ id: "places", value: { type: "choices" as const, selected: [0, 6] } }];
    expect(by(form, { type: "form", accept: true, values: far }).words).toBe(
      "You answered: Home, Choice 7",
    );
  });

  it("tells an answer of one's own with its group's choices", () => {
    const words = {
      type: "text" as const,
      format: null,
      min_length: null,
      max_length: null,
      default: null,
    };
    const places = (options: string[]): UiPrompt => ({
      ...form,
      fields: [
        field("places", {
          type: "choice",
          options,
          multiple: true,
          min_items: null,
          max_items: null,
          default: [],
        }),
        { ...field("places__other", words), label: "Other answer" },
        field("notes", words),
      ],
    });
    const prompt = places(["Home", "Shop", "Other"]);
    const answer = (selected: number[] | null, own: string | null): UiAnswer => ({
      type: "form",
      accept: true,
      values: [
        ...(selected === null
          ? []
          : [{ id: "places", value: { type: "choices" as const, selected } }]),
        ...(own === null
          ? []
          : [{ id: "places__other", value: { type: "text" as const, text: own } }]),
      ],
    });
    for (const [selected, own, told] of [
      // It stands for "Other", which is not said beside it.
      [[0, 2], "Garage", "Home, Garage"],
      [[2], "Garage", "Garage"],
      [[1], "Garage", "Shop, Garage"],
      [null, "Garage", "Garage"],
      // That word is the answer where nothing is written.
      [[2], " ", "Other"],
      [[0, 2], null, "Home, Other"],
      [[], null, null],
      [null, null, null],
    ] as const)
      expect(by(prompt, answer(selected && [...selected], own)).rows).toEqual([
        { asked: "The places", answer: told },
        { asked: "The notes", answer: null },
      ]);
    expect(by(prompt, answer([0, 2], "Garage")).words).toBe("You answered: Home, Garage");
    // Not sent, it was given nothing.
    const declined = { ...answer([0], "Garage"), accept: false } as UiAnswer;
    expect(by(prompt, declined).rows.map((row) => row.answer)).toEqual([null, null]);
    // Without a choice that stands for it, it is a field like any other.
    expect(by(places(["Home", "Shop"]), answer([0], "Garage")).rows).toEqual([
      { asked: "The places", answer: "Home" },
      { asked: "Other answer", answer: "Garage" },
      { asked: "The notes", answer: null },
    ]);
  });

  it("reads a day and a moment as people write them", () => {
    const told = (format: "date" | "date_time" | "email" | null, text: string) => {
      const kind = { type: "text" as const, min_length: null, max_length: null, default: null };
      const prompt: UiPrompt = { ...form, fields: [field("when", { ...kind, format })] };
      const values = [{ id: "when", value: { type: "text" as const, text } }];
      return by(prompt, { type: "form", accept: true, values }).rows[0]?.answer;
    };
    expect(told("date", "2026-12-26")).toBe("Dec 26, 2026");
    expect(told("date", "2027-01-05")).toBe("Jan 5, 2027");
    // Sent as a moment, read in local time.
    for (const [hour, minute, time] of [
      [0, 0, "12:00 AM"],
      [9, 5, "9:05 AM"],
      [12, 30, "12:30 PM"],
      [23, 59, "11:59 PM"],
    ] as const) {
      const moment = new Date(2026, 11, 26, hour, minute).toISOString();
      expect(told("date_time", moment)).toBe(`Dec 26, 2026, ${time}`);
    }
    // What is no date, or was asked for as something else, stays as it was typed.
    for (const text of ["2026-13-01", "2026-00-01", "soon", "12026-12-26"])
      expect(told("date", text)).toBe(text);
    expect(told("date_time", "soon")).toBe("soon");
    expect(told(null, "2026-12-26")).toBe("2026-12-26");
    expect(told("email", "2026-12-26")).toBe("2026-12-26");
  });

  it("says that a link was opened, and which", () => {
    expect(by(link, { type: "confirm", yes: true })).toEqual({
      words: "Opened in the browser",
      title: "Finish signing in.",
      over: "Finish signing in.",
      source: "ships",
      address: "https://ships.example.com/in",
      rows: [],
    });
    expect(by(link, { type: "confirm", yes: false }).words).toBe("You declined");
    // Its address is read as it was while it waited.
    const hidden = { ...link, url: "https://ships.example.com/\u202eni" };
    expect(by(hidden, { type: "confirm", yes: true }).address).toBe(
      "https://ships.example.com/<U+202E>ni",
    );
  });

  it("says whose doing it was where nobody here answered", () => {
    const words = (...end: Parameters<typeof settledQuestion>) => settledQuestion(...end).words;
    expect(words(select, { answer: null, by: "user" })).toBe("Dismissed");
    expect(words(select, { answer: null, by: "agent" })).toBe("Withdrawn by the agent");
    expect(words(select, { answer: null, by: "turn" })).toBe("Closed when the turn ended");
    expect(words(select, { answer: null, by: "system" })).toBe("Closed when the agent stopped");
    expect(words(select, { answer: { type: "select", index: 0 }, by: "auto" })).toBe(
      "Answered: Red",
    );
    expect(words(select, null)).toBe("No longer waiting for an answer");
  });

  it("has the agent's words as they were read, and the person's own as they typed them", () => {
    const hidden: UiPrompt = { ...select, message: "Which \u202eone?", options: ["Red \u202eone"] };
    expect(by(hidden, { type: "select", index: 0 })).toMatchObject({
      words: "You answered: Red <U+202E>one",
      title: "Which <U+202E>one?",
    });
    const input: UiPrompt = { type: "input", message: "Name?", placeholder: null };
    expect(by(input, { type: "input", text: "\u200fblue" }).words).toBe("You answered: \u200fblue");
    expect(by(input, { type: "input", text: " two\n lines " }).rows[0]?.answer).toBe(
      " two\n lines ",
    );
  });
});

describe("error card actions", () => {
  it("offer Retry for start failures only, on the newest card, while nothing runs", () => {
    for (const kind of [
      "agent_unavailable",
      "folder_missing",
      "folder_not_allowed",
      "spawn_failed",
      "start_timeout",
      "protocol_mismatch",
      "agent_exited",
    ] as const) {
      expect(isStartFailure(kind), kind).toBe(true);
      expect(errorActions(kind, { newest: true, live: false, resumable: false })).toEqual({
        retry: true,
        startFresh: false,
        recreate: false,
      });
    }
    for (const kind of [
      "agent_error",
      "protocol_error",
      "storage",
      "internal",
      "auth_required",
      "other",
    ] as const) {
      expect(errorActions(kind, { newest: true, live: false, resumable: true }), kind).toEqual({
        retry: false,
        startFresh: false,
        recreate: false,
      });
    }
    expect(
      errorActions("spawn_failed", { newest: false, live: false, resumable: true }).retry,
    ).toBe(false);
    expect(errorActions("spawn_failed", { newest: true, live: true, resumable: true }).retry).toBe(
      false,
    );
  });

  it("offer Start fresh when an earlier session may be what failed to continue", () => {
    expect(errorActions("start_timeout", { newest: true, live: false, resumable: true })).toEqual({
      retry: true,
      startFresh: true,
      recreate: false,
    });
  });

  it("offer Recreate folder only for the newest missing-folder start of a deleted worktree", () => {
    const context = { newest: true, live: false, resumable: false, recreatable: true };
    expect(errorActions("folder_missing", context)).toEqual({
      retry: true,
      startFresh: false,
      recreate: true,
    });
    // A plain folder that went missing, another start failure, an older card or a live session.
    expect(errorActions("folder_missing", { ...context, recreatable: false }).recreate).toBe(false);
    expect(errorActions("spawn_failed", context).recreate).toBe(false);
    expect(errorActions("folder_missing", { ...context, newest: false }).recreate).toBe(false);
    expect(errorActions("folder_missing", { ...context, live: true }).recreate).toBe(false);
  });
});

describe("words for protocol values", () => {
  it("names every status and folder state", () => {
    expect(statusWord("running")).toBe("Working");
    expect(statusWord("auth_required")).toBe("Sign-in needed");
    expect(statusWord("cancelling")).toBe("Stopping the turn");
    // What a session says of itself goes on from the word, and never says it twice.
    const said = (status: "starting" | "stopping", detail: string) =>
      statusWord(status) + statusMore(statusWord(status), detail);
    expect(said("starting", "Starting Claude Code")).toBe("Starting Claude Code");
    expect(said("stopping", "Stopping")).toBe("Stopping");
    expect(said("starting", "Resuming the earlier session")).toBe(
      "Starting · Resuming the earlier session",
    );
    expect(folderStateLabel("ok")).toBeNull();
    expect(folderStateLabel("missing")).toBe("folder missing");
    expect(folderStateLabel("not_allowed")).toBe("folder not allowed");
  });

  it("writes sign-in commands as the user types them, variables first", () => {
    expect(authCommandText({ label: "Sign in", argv: ["codex", "login"], env: [] }, false)).toBe(
      "codex login",
    );
    expect(
      authCommandText(
        {
          label: "Sign in",
          argv: ["claude", "/login", "--name", "my machine"],
          env: [
            ["CODEX_HOME", "/tmp/codex home"],
            ["MODE", "it's"],
          ],
        },
        false,
      ),
    ).toBe("CODEX_HOME='/tmp/codex home' MODE='it'\\''s' claude /login --name 'my machine'");
  });

  it("writes sign-in commands for PowerShell on Windows", () => {
    // A bare program runs as it is, as everywhere.
    expect(authCommandText({ label: "Sign in", argv: ["codex", "login"], env: [] }, true)).toBe(
      "codex login",
    );
    // Pi from its own installer, as a real sign-in card showed it: variables through $env:, a
    // quoted program called with &, quotes doubled inside quotes.
    expect(
      authCommandText(
        {
          label: "Sign in to openai",
          argv: [
            "C:\\Program Files\\nodejs\\node.exe",
            "C:\\Users\\me\\.pi\\agent\\install\\releases\\1.0.2\\cli.js",
            "auth",
            "login",
            "openai",
          ],
          env: [
            ["PI_MANAGED_INSTALL_ROOT", "C:\\Users\\me\\.pi\\agent\\install"],
            ["MODE", "it's"],
          ],
        },
        true,
      ),
    ).toBe(
      "$env:PI_MANAGED_INSTALL_ROOT='C:\\Users\\me\\.pi\\agent\\install'; $env:MODE='it''s'; & 'C:\\Program Files\\nodejs\\node.exe' 'C:\\Users\\me\\.pi\\agent\\install\\releases\\1.0.2\\cli.js' auth login openai",
    );
  });

  it("labels tokens with their scope, and context and cost when known", () => {
    expect(
      tokensLabel({
        input_tokens: 1200,
        output_tokens: 300,
        cache_read_tokens: 800,
        cache_write_tokens: null,
        reasoning_tokens: 0,
        scope: "turn",
      }),
    ).toBe("1.2k in · 300 out · 800 cached (this turn)");
    expect(
      tokensLabel({
        input_tokens: 5,
        output_tokens: 6,
        cache_read_tokens: null,
        cache_write_tokens: null,
        reasoning_tokens: 40,
        scope: "session",
      }),
    ).toBe("5 in · 6 out · 40 reasoning (this session)");
    expect(contextLabel(null)).toBeNull();
    expect(contextLabel({ context_used: 12_000, context_size: 200_000, cost: null })).toBe(
      "Context 12k of 200k",
    );
    expect(contextLabel({ context_used: 900, context_size: null, cost: null })).toBe("Context 900");
    expect(
      costLabel({
        context_used: null,
        context_size: null,
        cost: { amount: 0.0201, currency: "USD" },
      }),
    ).toBe("$0.0201");
    expect(costLabel({ context_used: null, context_size: null, cost: null })).toBeNull();
    expect(minutesLabel(1)).toBe("1 minute");
    expect(minutesLabel(3)).toBe("3 minutes");
  });

  it("orders options by category and names pending values", () => {
    const option = (id: string, category: ConfigOption["category"]): ConfigOption => ({
      id,
      name: id,
      description: null,
      category,
      kind: {
        type: "select",
        current: "a",
        choices: [
          { value: "a", name: "Alpha", description: null, group: null },
          { value: "b", name: "Beta", description: null, group: null },
        ],
      },
      pending: null,
    });
    const ordered = orderedOptions([
      option("other", "other"),
      option("mode", "mode"),
      option("model", "model"),
      option("effort", "effort"),
      option("model2", "model"),
    ]);
    expect(ordered.map((entry) => entry.id)).toEqual([
      "model",
      "model2",
      "effort",
      "mode",
      "other",
    ]);
    expect(pendingLabel(option("m", "mode"), { type: "choice", value: "b" })).toBe("Beta");
    expect(pendingLabel(option("m", "mode"), { type: "toggle", value: false })).toBe("off");
  });

  it("name thinking levels plainly, keeping a name the agent chose", () => {
    const level = (value: string, name = value) => levelName({ value, name });
    expect([level("default", "Default"), level("low"), level("xhigh"), level("max")]).toEqual([
      "Default",
      "Low",
      "Extra high",
      "Max",
    ]);
    expect(level("high", "High effort")).toBe("High effort");
    expect(level("turbo")).toBe("Turbo");
    expect(level("XHIGH")).toBe("Extra high");
    expect(levelShortName("Extra high")).toBe("X-high");
    expect(levelShortName("Medium")).toBe("Med");
    expect(levelShortName("High")).toBe("High");
  });
});

describe("the slash menu", () => {
  it("opens on a leading slash and filters by what follows it", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/mo")).toBe("mo");
    expect(slashQuery("/model x")).toBeNull();
    expect(slashQuery("hello /x")).toBeNull();
    expect(slashQuery("")).toBeNull();
    const commands = [
      { name: "compact", description: "", input_hint: null },
      { name: "model", description: "", input_hint: null },
      { name: "remodel", description: "", input_hint: null },
    ];
    expect(matchingCommands(commands, "mo").map((c) => c.name)).toEqual(["model", "remodel"]);
    expect(matchingCommands(commands, "").map((c) => c.name)).toEqual([
      "compact",
      "model",
      "remodel",
    ]);
    expect(matchingCommands(commands, "zz")).toEqual([]);
  });
});

describe("a chat row's time", () => {
  const now = Date.UTC(2026, 10, 25, 12, 0, 0);
  const minute = 60_000;
  const hour = 60 * minute;
  const day = 24 * hour;

  it("is as short as the row can hold", () => {
    expect(shortAgo(now - 20_000, now)).toBe("now");
    expect(shortAgo(now - 4 * minute, now)).toBe("4m");
    expect(shortAgo(now - 59 * minute, now)).toBe("59m");
    expect(shortAgo(now - 2 * hour, now)).toBe("2h");
    expect(shortAgo(now - 3 * day, now)).toBe("3d");
    expect(shortAgo(now - 15 * day, now)).toBe("2w");
    expect(shortAgo(now - 90 * day, now)).toBe("Aug 27");
  });

  it("says nothing for a time that is missing, and never runs backwards", () => {
    expect(shortAgo(0, now)).toBe("");
    expect(shortAgo(1, now)).toBe("");
    expect(shortAgo(Number.NaN, now)).toBe("");
    expect(shortAgo(now + 5 * minute, now)).toBe("now");
  });
});
