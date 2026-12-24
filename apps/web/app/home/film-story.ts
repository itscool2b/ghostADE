import type reel from "../film.json";

/**
 * What happens in the film (Film.tsx): one working day in the app, in eight chapters that follow
 * from one another. Every picture is a part of the real window (scripts/film.mjs, app/film.json);
 * here is when each comes and goes, where the camera looks and what the pointer does.
 */
export type PartName = keyof typeof reel.parts;
export type MarkName = keyof typeof reel.marks;
export type LineName = keyof typeof reel.ends;

/** What the camera shows: its left and top edge and its width, in points of the window. */
export type Look = readonly [x: number, y: number, width: number];

/**
 * How a part comes in. Most come at once, as the app lays its words out anew: words are never faded
 * over other words. A colour or a line on empty ground fades in. A pane slides in from the window's
 * right or its foot, a note pops up in its place, a dialog lifts, a page over the window unrolls
 * from its head, words come letter by letter or line by line, and a look grows as a circle from the
 * pointer.
 */
export type Coming =
  | "cut"
  | "fade"
  | "right"
  | "up"
  | "pop"
  | "lift"
  | "unroll"
  | "type"
  | "print"
  | "turn";

export interface Moment {
  /** How long it holds, in ms. */
  readonly ms: number;
  /** Where the camera goes, in a wide frame and in a phone's. Left out, it stays. */
  readonly look?: readonly [wide: Look, near: Look];
  /** How long the camera takes, where it should not be its usual time. */
  readonly glide?: number;
  /** Where the pointer goes. It stays there until it is sent somewhere else. */
  readonly hand?: MarkName;
  readonly press?: boolean;
  readonly show?: readonly (PartName | readonly [PartName, Coming])[];
  readonly hide?: readonly PartName[];
  /** The page over the window that is closed: it rolls up as it came down. */
  readonly close?: PartName;
  /** What Annotate outlines, with the words it gives it; null takes the outline away. */
  readonly outline?: readonly [MarkName, string] | null;
  /** The field the keyboard is in. */
  readonly caret?: LineName | null;
  /** What has just come about, lit for a moment. */
  readonly lit?: MarkName;
  /** The page's ghost is pleased with it. */
  readonly cheer?: boolean;
}

export interface Chapter {
  readonly name: string;
  readonly label: string;
  readonly title: string;
  readonly copy: string;
  /** What its picture shows, for whoever cannot see it. */
  readonly alt: string;
  /** The parts of the window that are there when it begins: what the chapter before it ended on. */
  readonly base: readonly PartName[];
  readonly moments: readonly Moment[];
}

/** How each part comes, where it is not simply there at once. */
export const COMING: Partial<Record<PartName, Coming>> = {
  annotating: "fade",
  version: "fade",
  "dashboard-row": "fade",
  terminal: "up",
  page: "right",
  diff: "right",
  note: "pop",
  palette: "lift",
  project: "unroll",
  dashboard: "unroll",
  "note-text": "type",
  "comment-text": "type",
  "name-text": "type",
  "value-text": "type",
  "tests-lines": "print",
};

const WHOLE: Look = [0, 0, 1440];
/** The chat as it is at first, alone in the window. */
const CHAT: Look = [464, 0, 976];
/** The chat and what stands beside it and under it, without the sidebar: from the top, and to the foot. */
const PANES: Look = [250, 0, 1190];
const DESK: Look = [250, 156, 1190];
/** The chat and the nearer part of what stands beside it, and so the terminal under it. */
const NEARER: Look = [250, 0, 950];
const FOOT: Look = [250, 337, 900];
/** The sidebar and the chat. */
const SIDE: Look = [0, 0, 868];
/** A page over the window, and one field of it. */
const SHEET: Look = [200, 24, 1040];
const FIELDS: Look = [260, 28, 920];
/** The themes in Settings, from the drawing over them to the agents' own. */
const GALLERY: Look = [480, 0, 720];
/** Settings, without the empty ground at its right. */
const SETTINGS: Look = [0, 0, 1200];
/** Upright, on a phone: one of the two panes that stand side by side, the whole of it. */
const TALK: Look = [250, 0, 594];
const PAGE: Look = [844, 0, 596];
/** And the end of the chat's bar, with the buttons that open what stands beside it. */
const BAR: Look = [690, 0, 750];

/** The pointer goes to something and presses it. */
const press = (hand: MarkName, ms: number, more: Partial<Moment> = {}): readonly Moment[] => [
  { ms, hand, ...more },
  { ms: 170, press: true },
];

/** The window once the change has been read: what the last four chapters lie over. */
const REVIEWED = [
  "side",
  "beside-diff",
  "terminal-diff",
  "diff",
  "posted",
  "posted-foot",
] as const satisfies readonly PartName[];

/** A theme is tried on: the drawing over the tiles wears the one the pointer rests on. */
type Tried = "bone" | "orchid" | "gruvbox" | "claude" | "aura";
const tryOn = (
  theme: Tried,
  way: number,
  stay: number,
  before?: Tried,
  more: Partial<Moment> = {},
): readonly Moment[] => [
  { ms: way, hand: theme, ...(before ? { hide: [`${before}-tile`] } : {}), ...more },
  {
    ms: stay,
    show: [`${theme}-drawn`, `${theme}-tile`],
    ...(before ? { hide: [`${before}-drawn`] } : {}),
  },
];
/** The palette after each letter that is typed, and how long until the next. */
const TYPED = [
  ["palette-1", 170],
  ["palette-2", 120],
  ["palette-3", 140],
  ["palette-4", 110],
  ["palette-5", 480],
] as const;
const typing: readonly Moment[] = TYPED.map(([name, ms], at) => ({
  ms,
  show: [name],
  hide: [TYPED[at - 1]?.[0] ?? "palette"],
}));

export const CHAPTERS = [
  {
    name: "window",
    label: "Window",
    title: "Keep it all in view.",
    copy: "Your chats, the answer and the terminal share one window.",
    alt: "Ghost’s window: chats grouped by project, an answer from Claude Code and a development server running below it.",
    base: ["side", "chat"],
    moments: [
      { ms: 1300, look: [WHOLE, [475, 0, 737]] },
      {
        ms: 1500,
        look: [CHAT, [500, 128, 470]],
      },
      ...press("dock", 900, {
        look: [CHAT, BAR],
      }),
      { ms: 2000, show: ["chat-docked", "terminal"], look: [DESK, [250, 313, 470]] },
    ],
  },
  {
    name: "browser",
    label: "Browser",
    title: "Point to a change.",
    copy: "Annotate sends the agent your note, screenshot and HTML.",
    alt: "Ghost’s Annotate tool on Cadence, an audio editor. The note on its Download button asks to show the size under it, with the version.",
    base: ["side", "chat-docked", "terminal"],
    moments: [
      ...press("globe", 1000, {
        look: [CHAT, BAR],
      }),
      { ms: 1500, show: ["beside", "terminal-beside", "page"], look: [PANES, PAGE] },
      ...press("annotate", 1050, {
        look: [PANES, PAGE],
      }),
      { ms: 320, show: ["annotating"] },
      { ms: 720, hand: "heading", outline: ["heading", "Heading  515×125"] },
      { ms: 520, hand: "lead", outline: ["lead", "Text  450×52"] },
      {
        ms: 860,
        hand: "download",
        outline: ["download", "Button  124×46"],
        look: [
          [560, 130, 880],
          [866, 190, 490],
        ],
      },
      { ms: 170, press: true },
      { ms: 700, outline: null, show: ["picked", "note", "noting"], caret: "note-text" },
      { ms: 1850, show: ["note-ready", "note-text"] },
      ...press("send-note", 620),
      {
        ms: 1500,
        caret: null,
        hide: ["picked", "note", "noting", "note-ready", "note-text"],
        show: ["sent"],
        look: [NEARER, TALK],
      },
      { ms: 1300, show: ["read"] },
    ],
  },
  {
    name: "terminal",
    label: "Terminal",
    title: "Run the fix.",
    copy: "Start a server or run tests in the terminal below your chat.",
    alt: "The page shows the version and the size under its Download button, and the tests have passed in the terminal below the chat.",
    base: ["side", "terminal-beside", "page", "annotating", "sent", "read"],
    moments: [
      {
        ms: 1900,
        show: ["edited", "version"],
        lit: "version",
        look: [PANES, [862, 170, 500]],
      },
      {
        ms: 1100,
        show: ["run", "run-tab"],
        look: [FOOT, [250, 313, 470]],
      },
      ...press("tests", 700),
      { ms: 380, show: ["tests"] },
      { ms: 2500, show: ["tests-tabs", "tests-lines"] },
      {
        ms: 2200,
        show: ["answered", "tests-ended"],
        cheer: true,
        look: [DESK, [250, 150, 600]],
      },
    ],
  },
  {
    name: "changes",
    label: "Diffs",
    title: "Check the diff.",
    copy: "Comment on any line. Undo the changes you don’t want.",
    alt: "The changes to Download.tsx beside the chat, with a comment on line 7 that asks to round the size to whole megabytes.",
    base: ["side", "page", "annotating", "version", "answered", "tests-ended"],
    moments: [
      ...press("changes", 1000, {
        look: [NEARER, TALK],
      }),
      {
        ms: 1500,
        show: ["beside-diff", "terminal-diff", "diff"],
        look: [PANES, [868, 0, 572]],
      },
      ...press("seventh", 1050, {
        look: [
          [560, 90, 880],
          [872, 130, 552],
        ],
      }),
      {
        ms: 520,
        show: ["hovered", "comment"],
        caret: "comment-text",
        look: [
          [560, 150, 880],
          [872, 160, 552],
        ],
      },
      { ms: 1350, show: ["comment-ready", "comment-text"] },
      ...press("post", 620),
      {
        ms: 2100,
        caret: null,
        hide: ["hovered", "comment", "comment-ready", "comment-text"],
        show: ["posted", "posted-foot"],
        look: [DESK, [868, 185, 572]],
      },
    ],
  },
  {
    name: "project",
    label: "Project",
    title: "See the whole project.",
    copy: "Time worked, lines changed and tokens across its chats.",
    alt: "A project’s page shows its chats, turns, time worked, lines changed, tokens and activity over the last 30 days.",
    base: REVIEWED,
    moments: [
      ...press("cadence", 1050, {
        look: [SIDE, [0, 20, 470]],
      }),
      { ms: 3000, show: ["project"], look: [SHEET, [276, 36, 600]] },
      ...press("chats", 850),
      { ms: 1900, hide: ["project"], show: ["project-chats"] },
    ],
  },
  {
    name: "environment",
    label: "Variables",
    title: "Set a variable once.",
    copy: "Every chat in the project gets it, with no restart.",
    alt: "The project’s Variables tab shows its variables, including one masked secret and the one that has just been added.",
    base: [...REVIEWED, "project-chats"],
    moments: [
      ...press("variables", 800, { look: [SHEET, [276, 36, 600]] }),
      { ms: 1200, hide: ["project-chats"], show: ["variables"] },
      ...press("add", 850, { look: [SHEET, [570, 36, 600]] }),
      {
        ms: 620,
        hide: ["variables"],
        show: ["adding"],
        caret: "name-text",
        look: [FIELDS, [300, 110, 490]],
      },
      { ms: 760, show: ["name-ready", "name-text"] },
      ...press("value", 520, {
        look: [FIELDS, [634, 110, 500]],
      }),
      {
        ms: 1150,
        hide: ["name-ready", "name-text"],
        show: ["value-ready", "value-text"],
        caret: "value-text",
      },
      ...press("save", 600),
      {
        ms: 2200,
        caret: null,
        hide: ["adding", "value-ready", "value-text"],
        show: ["added"],
        lit: "row",
        look: [SHEET, [276, 36, 600]],
      },
    ],
  },
  {
    name: "dashboard",
    label: "Dashboard",
    title: "See all your chats.",
    copy: "See who’s working and who needs your input.",
    alt: "The dashboard shows chats by status and a year of changes made by agents.",
    base: [...REVIEWED, "added"],
    moments: [
      ...press("dashboard", 1050, {
        close: "added",
        look: [SIDE, [0, 0, 470]],
      }),
      {
        ms: 1700,
        show: ["dashboard", "dashboard-row"],
        look: [
          [0, 0, 912],
          [150, 36, 690],
        ],
      },
      {
        ms: 2300,
        hand: "waiting",
        look: [
          [110, 30, 1220],
          [146, 100, 470],
        ],
      },
      {
        ms: 1500,
        look: [
          [110, 98, 1220],
          [146, 336, 420],
        ],
      },
      {
        ms: 2700,
        glide: 2400,
        look: [
          [420, 300, 912],
          [874, 336, 420],
        ],
      },
    ],
  },
  {
    name: "appearance",
    label: "Settings",
    title: "Set it up your way.",
    copy: "See each theme on a whole window before you choose it.",
    alt: "Settings in Bone, one of Ghost’s own colorways: a large preview over the tiles of all six, of Gruvbox and of every agent’s theme.",
    base: [...REVIEWED, "dashboard", "dashboard-row"],
    moments: [
      ...press("search", 1000, {
        close: "dashboard",
        hide: ["dashboard-row"],
        look: [SIDE, [0, 0, 470]],
      }),
      {
        ms: 700,
        show: ["palette"],
        look: [
          [240, 60, 960],
          [330, 60, 510],
        ],
      },
      ...typing,
      ...press("command", 560),
      { ms: 900, hide: ["palette-5"], show: ["settings"], look: [SETTINGS, GALLERY] },
      ...tryOn("claude", 900, 620, undefined, { look: [[364, 122, 960], GALLERY] }),
      ...tryOn("gruvbox", 360, 560, "claude"),
      ...tryOn("orchid", 560, 560, "gruvbox"),
      ...tryOn("bone", 420, 520, "orchid"),
      { ms: 170, press: true },
      { ms: 3000, show: [["bone", "turn"]], cheer: true, look: [SETTINGS, GALLERY] },
      ...tryOn("aura", 620, 260),
      { ms: 170, press: true },
      { ms: 1500, show: [["settings", "turn"]] },
    ],
  },
] as const satisfies readonly Chapter[];
