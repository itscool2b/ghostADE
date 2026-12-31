import { AgentMark, Ghost, StatusDot } from "@ghost/ui/graphite";
import {
  Archive,
  ArrowLeft,
  Bell,
  ChevronDown,
  CircleDot,
  Folder,
  FolderOpen,
  FolderPlus,
  GitPullRequest,
  Monitor,
  Plus,
  Settings,
  SquarePen,
} from "lucide-react";
import type { CSSProperties, ReactNode } from "react";
import { MODES } from "../../settings/AppearanceModes";
import { ThemeWindow } from "../../settings/ThemeWindow";
import "../../computers/computers.css";
import {
  AgentName,
  Ask,
  Box,
  Carried,
  ChatRow,
  Chats,
  Chosen,
  In,
  Lines,
  Menu,
  MenuRow,
  NavRow,
  ProjectRow,
  press,
  type Scene,
  Segment,
  SettingRow,
  Sheet,
  Switch,
  Turned,
  Typed,
} from "./kit";

/** Nothing is chosen: the chat stands under Chats, and later its menu moves it to a project. */
const noFolder: Scene = {
  moments: [
    { name: "box", ms: 700, hand: null },
    { name: "typing", ms: 850 },
    ...press("send"),
    { name: "made", ms: 1100, hand: null },
    ...press("chat", 520),
    { name: "menu", ms: 700 },
    ...press("move", 480),
    { name: "moved", ms: 2600, hand: null },
  ],
  still: "menu",
  draw: ({ since }) => {
    const moved = since("moved");
    return (
      <>
        <In on={!since("made")} from="above" leaves at={[24, 20, 312]}>
          <Box
            ready={since("typing")}
            hand="send"
            controls={<AgentName agent="claude-code" name="Claude Code" />}
          >
            <Ask gone={since("typing")}>What should the agent do?</Ask>
            <Typed text="Read this crash log" on={since("typing")} />
          </Box>
          <span className="scene-place scene-quiet">
            <Folder size={14} /> No folder
          </span>
        </In>
        <In on={since("made")} at={[52, 6, 256, 180]} className="scene-sheet scene-side">
          <In on={!moved}>
            <span className="chat-section-label">Chats</span>
            <Chats loose>
              <ChatRow title="Read this crash log" time="now" on hand="chat" />
            </Chats>
          </In>
          {/* The projects go up into its room, and it comes in under one of them. */}
          <Carried by={[0, moved ? -58 : 0]}>
            <span className="chat-section-label">Projects</span>
            <ProjectRow name="storefront" />
          </Carried>
          <Carried by={[0, moved ? -26 : 0]}>
            <Chats>
              <ChatRow title="Fix the checkout total" time="4m" />
            </Chats>
          </Carried>
          <In on={moved} from="above" late={2} at={[8, 62, 240]}>
            <Chats>
              <ChatRow title="Read this crash log" time="now" on />
            </Chats>
          </In>
        </In>
        <Menu on={since("menu") && !moved} grows="60% 0%" at={[162, 68, 176]}>
          <MenuRow mark={<FolderOpen size={16} />} hand="move">
            Move to a project…
          </MenuRow>
          <MenuRow mark={<FolderPlus size={16} />}>Make it a project…</MenuRow>
        </Menu>
      </>
    );
  },
};

const DAYS = [3, 5, 2, 7, 6, 1, 4, 8, 6, 9, 5, 7, 11, 12];

/** A project's name is pressed, and its page opens: its work, then its variables. */
const projectPage: Scene = {
  moments: [
    { name: "sidebar", ms: 600, hand: null },
    ...press("project"),
    { name: "page", ms: 1500 },
    ...press("variables"),
    { name: "secrets", ms: 2300, hand: null },
  ],
  still: "page",
  draw: ({ since }) => (
    <>
      <Sheet at={[12, 10, 176, 180]} className="scene-side">
        <span className="chat-section-label">Projects</span>
        <ProjectRow name="storefront" hand="project" />
        <Chats>
          <ChatRow title="Fix refunds" />
          <ChatRow title="Add search" />
        </Chats>
      </Sheet>
      <In
        on={since("page")}
        grows="0% 20%"
        at={[132, 16, 212, 180]}
        className="scene-sheet scene-over"
      >
        <span className="scene-title">
          <strong>storefront</strong>
          <span className="g-button g-button-24">
            <Plus size={12} /> New chat
          </span>
        </span>
        <span className="g-tabs scene-small-tabs">
          <Segment on={!since("secrets")}>Overview</Segment>
          <Segment on={since("secrets")} hand="variables">
            Variables
          </Segment>
        </span>
        <span className="scene-stack">
          <In on={!since("secrets")} from="left" className="scene-bars">
            {DAYS.map((share, day) => (
              <span
                // biome-ignore lint/suspicious/noArrayIndexKey: Days never move.
                key={day}
                data-on={since("page") ? "" : undefined}
                style={{ "--share": share / 12, "--day": day } as CSSProperties}
              />
            ))}
          </In>
          <In on={since("secrets")} from="right" className="scene-vars">
            <span>
              API_URL <span>localhost:5173</span>
            </span>
            <span>
              STRIPE_KEY <span>••••••••</span>
            </span>
          </In>
        </span>
      </In>
    </>
  ),
};

/** The archive opens where the projects were, and a chat comes back from it. */
const archivedChats: Scene = {
  moments: [
    { name: "projects", ms: 600, hand: null },
    ...press("archive"),
    { name: "archived", ms: 900 },
    ...press("old", 600),
    { name: "restored", ms: 700 },
    { name: "back", ms: 2300, hand: null },
  ],
  still: "archived",
  draw: ({ since }) => {
    const archive = since("archived") && !since("back");
    return (
      <Sheet at={[52, -7, 256, 180]} className="scene-side">
        <span className="scene-stack">
          <In on={!archive} from="left">
            <span className="chat-section-label">Projects</span>
            <ProjectRow name="storefront" />
            <Chats>
              <ChatRow title="Fix the checkout total" time="4m" />
              <In on={since("back")} from="above" late={3}>
                <ChatRow title="Move the pictures" time="now" on />
              </In>
            </Chats>
          </In>
          <In on={archive} from="right">
            <span className="chat-section-label">Archived</span>
            <ProjectRow name="storefront" />
            <Chats>
              <In on={!since("restored")}>
                <ChatRow title="Move the pictures" time="Nov 12" hand="old" />
              </In>
              <Carried by={[0, since("restored") ? -32 : 0]}>
                <ChatRow title="Try another font" time="Nov 9" />
              </Carried>
            </Chats>
          </In>
        </span>
        <span className="scene-nav-foot">
          <NavRow icon={archive ? ArrowLeft : Archive} hand="archive">
            {archive ? "Back to projects" : "Archived chats"}
          </NavRow>
        </span>
      </Sheet>
    );
  },
};

/** Three lanes: a chat that worked now needs an answer, and another has finished. */
const dashboard: Scene = {
  moments: [
    { name: "working", ms: 1200, hand: null },
    { name: "asks", ms: 1300 },
    { name: "finished", ms: 1000 },
    ...press("answer"),
    { name: "answered", ms: 2300, hand: null },
  ],
  still: "finished",
  draw: ({ since }) => (
    <>
      <Sheet at={[8, 8, 344, 190]} />
      <Lane left={16} name="Needs you" tone="volt" />
      <Lane left={128} name="Working" live />
      <Lane left={240} name="Finished" />
      <Carried at={[134, 36, 92]} by={since("asks") && !since("answered") ? [-112, 0] : [0, 0]}>
        <Agent
          title="Add refunds"
          agent="codex"
          state={since("asks") && !since("answered") ? "waiting" : "tool"}
          word={since("asks") && !since("answered") ? "Asks you" : "Working"}
        />
      </Carried>
      <span data-hand="answer" style={{ position: "absolute", left: 72, top: 72 }} />
      <Carried at={[134, 94, 92]} by={since("finished") ? [112, -58] : [0, 0]}>
        <Agent
          title="Fix the total"
          agent="claude-code"
          state={since("finished") ? "done" : "tool"}
          word={since("finished") ? "Finished" : "Working"}
        />
      </Carried>
    </>
  ),
};

function Lane({
  left,
  name,
  tone,
  live,
}: {
  left: number;
  name: string;
  tone?: "volt";
  live?: boolean;
}) {
  return (
    <span className="scene-lane" style={{ left }}>
      <span className="scene-row">
        {tone || live ? <StatusDot tone={tone} live={live} /> : <Chosen on />}
        {name}
      </span>
    </span>
  );
}

function Agent({
  title,
  agent,
  state,
  word,
}: {
  title: string;
  agent: string;
  state: "tool" | "waiting" | "done";
  word: string;
}) {
  return (
    <span className="scene-task">
      {title}
      <span data-on="">
        <AgentMark agent={agent} size={16} state={state} />
        <span className="scene-quiet">{word}</span>
      </span>
    </span>
  );
}

const WEEK = ["Mon", "Tue", "Wed", "Thu", "Fri"] as const;

/** A schedule is switched on, and from then on every weekday has its finished run. */
const schedules: Scene = {
  moments: [
    { name: "off", ms: 700, hand: null },
    ...press("switch"),
    { name: "on", ms: 1000, hand: null },
    { name: "Mon", ms: 760 },
    { name: "Tue", ms: 560 },
    { name: "Wed", ms: 480 },
    { name: "Thu", ms: 480 },
    { name: "Fri", ms: 2700 },
  ],
  still: "Fri",
  draw: ({ since }) => (
    <>
      <Sheet at={[24, 14, 312, 180]}>
        <SettingRow
          mark={<AgentMark agent="claude-code" size={20} />}
          name="Morning triage"
          line="Weekdays at 09:00"
        >
          <Switch on={since("on")} hand="switch" />
        </SettingRow>
      </Sheet>
      {WEEK.map((day, index) => (
        <In
          key={day}
          on={since("on")}
          late={index}
          at={[36 + index * 59, 78, 52]}
          className="scene-task"
        >
          {day}
          <span data-on={since(day) ? "" : undefined}>
            <AgentMark agent="claude-code" size={16} state="done" />
          </span>
        </In>
      ))}
    </>
  ),
};

/** Something happens elsewhere, an agent starts by itself, and there is a pull request. */
const automations: Scene = {
  moments: [
    { name: "nothing", ms: 500, hand: null },
    { name: "issue", ms: 900 },
    { name: "runs", ms: 900 },
    { name: "works", ms: 1500 },
    { name: "passes", ms: 760 },
    { name: "request", ms: 2700 },
  ],
  still: "request",
  draw: ({ since }) => (
    <>
      <svg className="scene-wire" viewBox="0 0 360 156" aria-hidden="true" focusable="false">
        <path d="M132 78H160M200 78H228" />
        <path d="M132 78H160" pathLength={1} data-on={since("runs") ? "" : undefined} />
        <path d="M200 78H228" pathLength={1} data-on={since("passes") ? "" : undefined} />
      </svg>
      <In
        on={since("issue")}
        from="left"
        at={[16, 50, 116, 56]}
        className="scene-sheet scene-event"
      >
        <CircleDot size={14} />
        <span>
          New issue
          <span className="scene-quiet">#41 A cent off</span>
        </span>
      </In>
      <span className="scene-hub" data-on={since("works") ? "" : undefined}>
        <Turned turned={since("works")}>
          {[
            <span key="ghost" className="scene-hub-ghost">
              <Ghost calm small />
            </span>,
            <AgentMark
              key="agent"
              agent="claude-code"
              size={32}
              state={since("request") ? "done" : "tool"}
            />,
          ]}
        </Turned>
      </span>
      <In
        on={since("request")}
        grows="0% 50%"
        at={[228, 50, 116, 56]}
        className="scene-sheet scene-event"
      >
        <GitPullRequest size={14} />
        <span>
          Pull request
          <span className="scene-quiet">#42 Rounding</span>
        </span>
      </In>
    </>
  ),
};

/** The bell counts, and opens on what happened. */
const notifications: Scene = {
  moments: [
    { name: "quiet", ms: 600, hand: null },
    { name: "one", ms: 620 },
    { name: "two", ms: 700 },
    ...press("bell"),
    { name: "open", ms: 3000, hand: null },
  ],
  still: "open",
  draw: ({ since }) => (
    <>
      <Sheet at={[36, -20, 288, 210]} className="scene-side scene-low">
        <ProjectRow name="storefront" />
        <Chats>
          <ChatRow title="Fix the checkout total" time="4m" />
          <ChatRow title="Add search to the catalog" time="2h" />
        </Chats>
        <span className="scene-foot">
          <span className="scene-foot-ghost">
            <Ghost calm small />
          </span>
          <span className="scene-row">
            <StatusDot tone="green" />
            <span className="g-button g-button-ghost g-button-28 g-button-icon" data-hand="bell">
              <span className="chat-inbox-bell" data-attention={since("one") ? "new" : undefined}>
                <Bell
                  key={since("two") ? "two" : since("one") ? "one" : "none"}
                  size={16}
                  data-ring={since("one") ? "" : undefined}
                />
                {since("one") && !since("open") ? (
                  <span className="chat-inbox-count" key={since("two") ? 2 : 1}>
                    {since("two") ? 2 : 1}
                  </span>
                ) : null}
              </span>
            </span>
            <span className="g-button g-button-ghost g-button-28 g-button-icon">
              <Settings size={16} />
            </span>
          </span>
        </span>
      </Sheet>
      <Menu on={since("open")} grows="76% 100%" at={[44, 4, 272]} className="scene-news">
        <News
          mark={<AgentMark agent="codex" size={18} />}
          name="Codex needs an answer"
          line="Add refunds · now"
        />
        <News
          mark={<AgentMark agent="claude-code" size={18} />}
          name="Claude Code changed memory"
          line="storefront · 2 minutes ago"
        />
      </Menu>
    </>
  ),
};

function News({ mark, name, line }: { mark: ReactNode; name: string; line: string }) {
  return (
    <span className="scene-new">
      {mark}
      <span className="scene-grow">
        {name}
        <span className="scene-quiet">{line}</span>
      </span>
    </span>
  );
}

/** Settings is gone through to Remote access, which is turned on, and the light goes green. */
const settings: Scene = {
  moments: [
    { name: "general", ms: 700, hand: null },
    ...press("remote"),
    { name: "page", ms: 700 },
    ...press("switch"),
    { name: "on", ms: 2500, hand: null },
  ],
  still: "on",
  draw: ({ since }) => (
    <Sheet at={[16, 10, 364, 190]} className="scene-window scene-settings">
      <span className="scene-window-side" data-glide="">
        {["General", "Agents", "Remote access", "About"].map((name) => (
          <span
            key={name}
            className="scene-nav-item"
            aria-current={name === (since("page") ? "Remote access" : "General")}
            data-hand={name === "Remote access" ? "remote" : undefined}
          >
            {name}
          </span>
        ))}
      </span>
      <span className="scene-window-pane">
        <In on={!since("page")} from="above" at={[16, 12, 200]} className="scene-plan">
          <span className="g-statement">General</span>
          <span className="g-card">
            <SettingRow name="Notifications" line="When a chat needs you">
              <Switch on />
            </SettingRow>
            <SettingRow name="Tour" line="Take it again">
              <span className="g-button g-button-24">Start</span>
            </SettingRow>
          </span>
        </In>
        <In on={since("page")} at={[16, 12, 200]} className="scene-plan">
          <span className="g-statement">Remote access</span>
          <span className="g-card">
            <SettingRow name="Remote access" line="From your phone">
              <Switch on={since("on")} hand="switch" />
            </SettingRow>
          </span>
          <In on={since("on")} className="scene-row scene-quiet">
            <StatusDot tone="green" /> Your phone is connected
          </In>
        </In>
      </span>
    </Sheet>
  ),
};

/** A switch and the row it reveals, as they appear in Settings. */
function settingSwitch(heading: string, title: string, detail: string, extra: ReactNode): Scene {
  return {
    moments: [
      { name: "general", ms: 700, hand: null },
      ...press("switch"),
      { name: "on", ms: 2500, hand: null },
    ],
    still: "on",
    draw: ({ since }) => (
      <Sheet at={[36, 16, 324, 178]} className="scene-window">
        <In on at={[16, 12, 288]} className="scene-plan">
          <span className="g-statement">{heading}</span>
          <span className="g-card">
            <SettingRow name={title} line={detail}>
              <Switch on={since("on")} hand="switch" />
            </SettingRow>
            {since("on") ? extra : null}
          </span>
        </In>
      </Sheet>
    ),
  };
}

const quick = settingSwitch(
  "Quick window",
  "Start a chat from anywhere",
  "While Ghost is running",
  <SettingRow name="Shortcut" line="Choose your keys">
    <span className="g-button g-button-24">Ctrl + Alt + Space</span>
  </SettingRow>,
);

const commandLine = settingSwitch(
  "Command line",
  "Use ghost in a terminal",
  "In this profile",
  <SettingRow name="Agents in a chat may use it" line="Access to other chats">
    <Switch on={false} />
  </SettingRow>,
);

const extensions = settingSwitch(
  "Experiments",
  "Extensions",
  "Add local programs",
  <SettingRow name="Manage extensions" line="Review permissions">
    <span className="g-button g-button-24">Open</span>
  </SettingRow>,
);

const projectChecks = settingSwitch(
  "Checks",
  "Run after changes",
  "Run the project’s tests",
  <SettingRow name="Send failures back" line="Let the agent try again">
    <span className="g-button g-button-24">Off</span>
  </SettingRow>,
);

/** Another computer needs an answer: its row opens its chats in the place of one, and it gets it. */
const computers: Scene = {
  moments: [
    { name: "here", ms: 700, hand: null },
    { name: "asks", ms: 800 },
    ...press("studio"),
    { name: "there", ms: 1300 },
    ...press("allow"),
    { name: "allowed", ms: 2500, hand: null },
  ],
  still: "there",
  draw: ({ since }) => {
    const waits = since("asks") && !since("allowed");
    return (
      <Sheet at={[16, 10, 364, 190]} className="scene-window">
        <span className="scene-window-side scene-computers">
          <span>
            <span className="chat-section-label">Projects</span>
            <Chats>
              <ChatRow title="Fix refunds" on={!since("there")} />
            </Chats>
          </span>
          <span>
            <span className="chat-section-label">Computers</span>
            <span
              className="chat-row computer-row"
              aria-current={since("there")}
              data-hand="studio"
            >
              <span className="chat-row-mark">
                <Monitor size={16} />
              </span>
              <span className="chat-row-title">studio</span>
              {waits ? (
                <span className="chat-nav-count">
                  <StatusDot tone="volt" />1
                </span>
              ) : null}
            </span>
          </span>
        </span>
        <span className="scene-window-pane">
          <In on={!since("there")} from="here" at={[20, 18, 190]}>
            <Lines widths={[84, 96, 62]} />
          </In>
          <In on={since("there")} grows="0% 60%" at={[16, 12, 200]} className="scene-plan">
            <span className="g-statement">studio</span>
            <span className="g-card">
              <SettingRow name="Train the model" line={since("allowed") ? "Working" : "Asks you"}>
                {since("allowed") ? (
                  <StatusDot live />
                ) : (
                  <span className="g-button g-button-primary g-button-24" data-hand="allow">
                    Allow
                  </span>
                )}
              </SettingRow>
              <SettingRow name="Nightly tests" line="Finished">
                <Chosen on />
              </SettingRow>
            </span>
          </In>
        </span>
      </Sheet>
    );
  },
};

/** The window turns from the button that was pressed: to dark, and back to light. */
const themes: Scene = {
  moments: [
    { name: "white", ms: 800, hand: null },
    ...press("dark"),
    { name: "night", ms: 1700 },
    ...press("light", 600),
    { name: "day", ms: 1900, hand: null },
  ],
  still: "night",
  draw: ({ since }) => (
    <>
      <span className="scene-look">
        <ThemeWindow appearance="light" />
        <span
          data-on={since("night") ? "" : undefined}
          style={{ "--from": "64% 118%" } as CSSProperties}
        >
          <ThemeWindow appearance="dark" />
        </span>
        <span
          data-on={since("day") ? "" : undefined}
          style={{ "--from": "36% 118%" } as CSSProperties}
        >
          <ThemeWindow appearance="light" />
        </span>
      </span>
      <span className="g-segmented scene-modes">
        {MODES.map(({ value, name }) => (
          <Segment
            key={value}
            on={value === (since("night") && !since("day") ? "dark" : "light")}
            hand={value}
          >
            {name}
          </Segment>
        ))}
      </span>
    </>
  ),
};

/** The delay is made longer, and a chat that was on its way out stays. */
const chatCleanup: Scene = {
  moments: [
    { name: "ten", ms: 900, hand: null },
    ...press("delay"),
    { name: "menu", ms: 560 },
    ...press("thirty", 480),
    { name: "chosen", ms: 2700, hand: null },
  ],
  still: "chosen",
  draw: ({ since }) => (
    <>
      <Sheet at={[24, 10, 312, 180]} className="scene-cleanup">
        <SettingRow name="Auto-archive" line="For chats gone quiet">
          <span className="g-button g-button-28 g-button-outline" data-hand="delay">
            <Turned turned={since("chosen")}>{["After 10 days", "After 30 days"]}</Turned>
            <ChevronDown size={12} />
          </span>
        </SettingRow>
        <span className="scene-kept">
          <Kept title="Add search to the catalog" days="2 days ago" kept />
          <Kept title="Compare two payment pages" days="12 days ago" kept={since("chosen")} />
          <Kept title="Try another font" days="31 days ago" kept={false} />
        </span>
      </Sheet>
      <Menu
        on={since("menu") && !since("chosen")}
        grows="80% 0%"
        at={[196, 50, 128]}
        className="scene-delays"
      >
        <MenuRow chosen={!since("chosen")}>After 10 days</MenuRow>
        <MenuRow chosen={false}>After 14 days</MenuRow>
        <MenuRow chosen={since("chosen")} hand="thirty">
          After 30 days
        </MenuRow>
      </Menu>
    </>
  ),
};

function Kept({ title, days, kept }: { title: string; days: string; kept: boolean }) {
  return (
    <span className="scene-keep" data-kept={kept ? "" : undefined}>
      <span className="scene-grow">{title}</span>
      <Turned turned={kept}>
        {[
          <span key="gone" className="scene-row">
            <Archive size={12} /> Archived
          </span>,
          days,
        ]}
      </Turned>
    </span>
  );
}

export const ORGANIZE: Readonly<Record<string, Scene>> = {
  "no-folder": noFolder,
  "project-page": projectPage,
  "project-checks": projectChecks,
  "archived-chats": archivedChats,
  dashboard,
  schedules,
  automations,
  notifications,
  settings,
  quick,
  "command-line": commandLine,
  extensions,
  computers,
  themes,
  "chat-cleanup": chatCleanup,
};

/** What the light goes to in the invitation: its middle, and its size. */
const LIT: Readonly<Record<string, readonly [x: number, y: number, w: number, h: number]>> = {
  new: [84, 36, 114, 38],
  box: [234, 123, 166, 54],
  chats: [79, 90, 100, 66],
};

/** The invitation: the light goes over a small window, and the ghost flies ahead of it. */
export const INVITATION: Scene = {
  moments: [
    { name: "new", ms: 1500, hand: null },
    { name: "box", ms: 1700 },
    { name: "chats", ms: 1700 },
  ],
  still: "box",
  draw: ({ since }) => {
    const [x, y, w, h] = LIT[since("chats") ? "chats" : since("box") ? "box" : "new"] ?? [
      0, 0, 0, 0,
    ];
    return (
      <>
        <Sheet at={[24, 14, 312, 180]} className="scene-window">
          <span className="scene-window-side">
            <NavRow icon={SquarePen}>New chat</NavRow>
            <Lines widths={[72, 88, 60]} />
          </span>
          <span className="scene-window-pane">
            <Lines at={[20, 44, 148]} widths={[92, 80, 44]} />
            <span
              className="scene-box"
              style={{ position: "absolute", left: 12, top: 88, width: 156 }}
            >
              <span className="scene-box-words">
                <Lines widths={[62]} />
              </span>
            </span>
          </span>
        </Sheet>
        <span
          className="scene-light"
          style={{
            transform: `translate(${x - 50}px, ${y - 25}px) scale(${w / 100}, ${h / 50})`,
          }}
        />
        <span className="scene-guide" style={{ transform: `translateX(${x + w / 2 + 6}px)` }}>
          <span style={{ transform: `translateY(${y - 16}px)` }}>
            <Ghost calm small />
          </span>
        </span>
      </>
    );
  },
};
