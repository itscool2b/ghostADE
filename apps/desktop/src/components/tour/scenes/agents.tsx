import { BotMark } from "@ghost/ui/bot-mark";
import { AgentMark, Logo, Meter } from "@ghost/ui/graphite";
import { Check, Ellipsis, Mic, Smartphone, X } from "lucide-react";
import { AccountAvatar } from "../../chat/AccountPicker";
import { Bolt } from "../../chat/SpeedButton";
import {
  AgentName,
  Ask,
  Box,
  Carried,
  Chosen,
  In,
  Lines,
  Menu,
  MenuRow,
  press,
  Said,
  type Scene,
  Segment,
  SettingRow,
  Sheet,
  Switch,
  Turned,
  Typed,
  Working,
} from "./kit";

/** The chat goes to another agent, and a summary goes with it. */
const chatAgent: Scene = {
  moments: [
    { name: "claude", ms: 600, hand: null },
    ...press("agent"),
    { name: "codex", ms: 420, hand: null },
    { name: "written", ms: 620 },
    { name: "passed", ms: 700 },
    { name: "working", ms: 2600 },
  ],
  still: "working",
  draw: ({ since }) => (
    <>
      <span className="scene-tile" style={{ position: "absolute", left: 40, top: 14 }}>
        <AgentMark agent="claude-code" size={44} />
      </span>
      <span className="scene-tile" style={{ position: "absolute", left: 276, top: 14 }}>
        <AgentMark agent="codex" size={44} state={since("working") ? "tool" : "idle"} />
      </span>
      <Carried at={[100, 6, 92]} by={[since("passed") ? 66 : 0, 0]}>
        <In on={since("written")} from="left" className="scene-sheet scene-paper">
          <strong>Summary</strong>
          <Lines widths={[96, 70]} />
        </In>
      </Carried>
      <Box
        at={[24, 72, 312]}
        controls={
          <span className="scene-pill" data-hand="agent">
            <Turned turned={since("codex")}>
              {[
                <AgentName key="claude" agent="claude-code" name="Claude Code" more />,
                <AgentName key="codex" agent="codex" name="Codex" more />,
              ]}
            </Turned>
          </span>
        }
      >
        <Ask gone={since("codex")}>Message Claude Code</Ask>
        <Ask gone={!since("codex")}>Message Codex</Ask>
      </Box>
    </>
  ),
};

/** The account that is nearly used up makes way for the one that is not. */
const accountSwitch: Scene = {
  moments: [
    { name: "box", ms: 500, hand: null },
    ...press("account"),
    { name: "menu", ms: 900 },
    ...press("work", 520),
    { name: "picked", ms: 900 },
    { name: "done", ms: 1900, hand: null },
  ],
  still: "picked",
  draw: ({ since }) => (
    <>
      <Box
        at={[24, 74, 312]}
        controls={
          <>
            <AgentName agent="claude-code" name="Claude Code" />
            <span className="scene-pill" data-hand="account">
              <Turned turned={since("picked")}>
                {[
                  <AccountAvatar key="main" name="Main" peak={92} warns />,
                  <AccountAvatar key="work" name="Work" peak={18} />,
                ]}
              </Turned>
            </span>
          </>
        }
      >
        <Ask>Message Claude Code</Ask>
      </Box>
      <Menu on={since("menu") && !since("done")} grows="84% 100%" at={[86, 4, 228]}>
        <Account name="Main account" used={0.92} chosen={!since("picked")} />
        <Account name="Work" used={0.18} chosen={since("picked")} hand="work" />
      </Menu>
    </>
  ),
};

function Account({
  name,
  used,
  chosen,
  hand,
}: {
  name: string;
  used: number;
  chosen: boolean;
  hand?: string;
}) {
  return (
    <span className="g-menu-item scene-account" data-hand={hand}>
      <span className="scene-grow">
        {name}
        <span className="scene-quiet">This week {Math.round(used * 100)}%</span>
        <Meter share={used} tone={used > 0.9 ? "amber" : undefined} />
      </span>
      <Chosen on={chosen} />
    </span>
  );
}

/** A saved message is put in the box for review. */
const savedPrompts: Scene = {
  moments: [
    { name: "list", ms: 850, hand: null },
    ...press("insert"),
    { name: "message", ms: 2300, hand: null },
  ],
  still: "message",
  draw: ({ since }) => (
    <Sheet at={[26, 32, 308, 140]}>
      <In on at={[16, 16]}>
        <strong>Saved prompts</strong>
      </In>
      <In on={!since("message")} at={[16, 56]}>
        <Segment hand="insert" on>
          Review my changes
        </Segment>
      </In>
      <In on={since("message")} at={[16, 56, 276]}>
        Review my changes to {"{file}"}.
      </In>
      <In on={since("message")} at={[16, 96, 276]}>
        <span className="scene-quiet">Tab moves between blanks.</span>
      </In>
    </Sheet>
  ),
};

const speed: Scene = {
  moments: [
    { name: "ordinary", ms: 850, hand: null },
    ...press("fast"),
    { name: "faster", ms: 2300, hand: null },
  ],
  still: "faster",
  draw: ({ since }) => (
    <Sheet at={[26, 32, 308, 140]}>
      <In on at={[16, 16]}>
        <strong>Speed</strong>
      </In>
      <In on at={[16, 48, 276]}>
        <span className="g-segmented">
          <Segment on={!since("faster")}>Standard</Segment>
          <Segment hand="fast" on={since("faster")}>
            <Bolt size={14} filled={since("faster")} /> Fast
          </Segment>
        </span>
      </In>
      <In on at={[16, 96, 276]}>
        <span className="scene-quiet">Fast may use more of your allowance.</span>
      </In>
    </Sheet>
  ),
};

/** The agent is at work; what is written now goes into its turn, and the work goes on. */
const composer: Scene = {
  moments: [
    { name: "working", ms: 800, hand: null },
    { name: "typing", ms: 1000 },
    ...press("steer"),
    { name: "sent", ms: 900, hand: null },
    { name: "read", ms: 2400 },
  ],
  still: "read",
  draw: ({ since }) => (
    <Sheet at={[16, 8, 328, 190]}>
      <In on={since("sent")} at={[0, 10, 312]} className="scene-mine">
        <Said>Cover refunds too</Said>
      </In>
      <Carried at={[16, 12]} by={[0, since("sent") ? 40 : 0]}>
        <In on>
          <Working
            agent="claude-code"
            words={
              <Turned turned={since("read")}>{["Editing checkout.ts", "Adding refunds"]}</Turned>
            }
          />
        </In>
      </Carried>
      <Carried at={[10, 52, 308]} by={[0, since("sent") ? 32 : 0]}>
        <Box
          working={!since("typing") || since("sent")}
          controls={
            <span className="scene-tool">
              <Mic size={14} />
            </span>
          }
          send={
            since("typing") && !since("sent") ? (
              <span className="chat-send-group" data-split="">
                <span className="chat-steer scene-word" data-hand="steer">
                  Steer
                </span>
                <span className="chat-steer scene-word">Queue</span>
              </span>
            ) : undefined
          }
        >
          <Ask gone={since("typing") && !since("sent")}>Queue a message for Claude Code</Ask>
          <In on={!since("sent")} from="above" leaves at={[16, 12]}>
            <Typed text="Cover refunds too" on={since("typing")} />
          </In>
        </Box>
      </Carried>
    </Sheet>
  ),
};

const PLAN = ["Add up the lines before tax", "Round the total once", "Check it against receipts"];

/** A plan is read, accepted and then done, a step at a time. */
const reviewPlans: Scene = {
  moments: [
    { name: "plan", ms: 1100, hand: null },
    ...press("accept", 700),
    { name: "accepted", ms: 520, hand: null },
    { name: "step-0", ms: 560 },
    { name: "step-1", ms: 560 },
    { name: "step-2", ms: 2300 },
  ],
  still: "step-1",
  draw: ({ since }) => (
    <Sheet at={[36, 8, 288, 180]} className="scene-page scene-plan">
      <span className="g-statement">Round the total once</span>
      <span>
        {PLAN.map((step, i) => (
          <span key={step} className="scene-step" data-done={since(`step-${i}`) ? "" : undefined}>
            <span className="scene-step-mark">
              {i + 1}
              <Check size={12} strokeWidth={2.25} />
            </span>
            {step}
          </span>
        ))}
      </span>
      <span className="scene-plan-foot">
        <In on={!since("accepted")} from="here">
          <span className="g-button g-button-primary g-button-28" data-hand="accept">
            Accept plan
          </span>
          <span className="g-button g-button-28">Request changes</span>
        </In>
        <In on={since("accepted") && !since("step-2")} at={[0, 6]}>
          <Working words="Claude Code is on it" />
        </In>
        <In on={since("step-2")} late={2} at={[0, 6]} className="scene-quiet">
          Done in 41 s
        </In>
      </span>
    </Sheet>
  ),
};

/** The chat's own menu: how full the agent's memory is, and a way to make room. */
const chatMore: Scene = {
  moments: [
    { name: "chat", ms: 500, hand: null },
    ...press("more"),
    { name: "menu", ms: 1000 },
    ...press("compact", 520),
    { name: "compacted", ms: 2700, hand: null },
  ],
  still: "menu",
  draw: ({ since }) => (
    <Sheet at={[16, 8, 380, 190]}>
      <span className="scene-head">
        <strong>Fix the checkout total</strong>
        <span
          className="g-button g-button-ghost g-button-28 g-button-icon scene-more"
          data-hand="more"
        >
          <Ellipsis size={16} />
        </span>
      </span>
      <Lines at={[16, 54, 130]} widths={[92, 100, 74, 88, 40]} />
      <Menu on={since("menu")} grows="92% 0%" at={[118, 30, 202]}>
        <span className="scene-session">
          <span>
            <AgentMark agent="claude-code" size={16} /> Claude Code
          </span>
          <Turned turned={since("compacted")}>
            {[
              <span key="full" className="scene-quiet">
                Context 148k of 200k
              </span>,
              <span key="room" className="scene-quiet">
                Context 31k of 200k
              </span>,
            ]}
          </Turned>
          <Meter share={since("compacted") ? 0.155 : 0.74} />
        </span>
        <MenuRow hand="compact">Compact conversation</MenuRow>
      </Menu>
    </Sheet>
  ),
};

/** The agent's own page of plugins: one is turned on. */
const customize: Scene = {
  moments: [
    { name: "page", ms: 800, hand: null },
    ...press("plugin", 700),
    { name: "on", ms: 1100 },
    ...press("mcp", 700),
    { name: "servers", ms: 2300, hand: null },
  ],
  still: "on",
  draw: ({ since }) => (
    <Sheet at={[28, 6, 304, 182]} className="scene-page scene-customize">
      <span className="g-tabs">
        <Segment on={!since("servers")}>Plugins</Segment>
        <Segment on={since("servers")} hand="mcp">
          MCP servers
        </Segment>
      </span>
      <span className="scene-stack">
        <In on={!since("servers")} from="left" className="g-card">
          <SettingRow name="Code review" line="Reads a change before you do">
            <Switch on />
          </SettingRow>
          <SettingRow name="Release notes" line="Drafts them from the commits">
            <Switch on={since("on")} hand="plugin" />
          </SettingRow>
        </In>
        <In on={since("servers")} from="right" className="g-card">
          <SettingRow name="github" line="Issues and pull requests">
            <span className="g-state">
              <span className="g-status-dot" data-tone="green" /> Connected
            </span>
          </SettingRow>
          <SettingRow name="postgres" line="The storefront’s database">
            <span className="g-state">
              <span className="g-status-dot" data-tone="green" /> Connected
            </span>
          </SettingRow>
        </In>
      </span>
    </Sheet>
  ),
};

/** What you keep saying becomes a rule, and it goes into the file once you add it. */
const rulesFromChats: Scene = {
  moments: [
    { name: "said", ms: 1200, hand: null },
    ...press("look", 700),
    { name: "found", ms: 1500 },
    ...press("add", 600),
    { name: "added", ms: 2600, hand: null },
  ],
  still: "found",
  draw: ({ since }) => (
    <Sheet at={[28, 8, 304, 190]}>
      <span className="scene-head">
        <strong>Rules from your chats</strong>
        <In on={!since("found")} from="here">
          <span className="g-button g-button-outline g-button-28" data-hand="look">
            Look for rules
          </span>
        </In>
      </span>
      <span className="scene-stack scene-rules">
        <In on={!since("found")} from="above" leaves className="scene-rules-said">
          <Said>tests?</Said>
          <Said>The tests first, please</Said>
          <Said>Did you run the tests?</Said>
        </In>
        <In on={since("found") && !since("added")} className="g-card">
          <span className="scene-rule">
            <span className="settings-check">
              <input type="checkbox" checked readOnly />
              <span>
                Run the tests before you finish
                <span className="scene-quiet">You said this in 5 chats</span>
              </span>
            </span>
            <span className="g-button g-button-primary g-button-28" data-hand="add">
              Add 1 rule
            </span>
          </span>
        </In>
        <In on={since("added")} from="right" className="g-card">
          <span className="scene-rule">
            <span className="scene-quiet">AGENTS.md</span>
            <span className="scene-mono">## Rules from chats</span>
            <span className="scene-mono">- Run the tests before you finish</span>
          </span>
        </In>
      </span>
    </Sheet>
  ),
};

const LANES = ["To do", "Doing", "Done"];

/** A task goes across the board, and a worker takes the next one. A lane makes room before one comes. */
const softwareFactory: Scene = {
  moments: [
    { name: "board", ms: 900, hand: null },
    { name: "first", ms: 1500 },
    { name: "second", ms: 1300 },
    { name: "done", ms: 2300 },
  ],
  still: "second",
  draw: ({ since }) => (
    <>
      <Sheet at={[8, 8, 344, 190]} />
      {LANES.map((lane, i) => (
        <span key={lane} className="scene-lane" style={{ left: 16 + i * 112 }}>
          {lane}
        </span>
      ))}
      <Carried
        at={[22, 36, 92]}
        by={[since("second") ? 224 : since("first") ? 112 : 0, since("done") ? 58 : 0]}
      >
        <Task
          title="Round once"
          agent="claude-code"
          at={since("second") ? "done" : since("first") ? "tool" : null}
        />
      </Carried>
      <Carried
        at={[22, 94, 92]}
        by={[since("done") ? 224 : since("second") ? 112 : 0, since("first") ? -58 : 0]}
        late={since("second") && !since("done") ? 0 : 2}
      >
        <Task
          title="Test refunds"
          agent="codex"
          at={since("done") ? "done" : since("second") ? "tool" : null}
        />
      </Carried>
    </>
  ),
};

function Task({ title, agent, at }: { title: string; agent: string; at: "tool" | "done" | null }) {
  return (
    <span className="scene-task">
      {title}
      <span data-on={at ? "" : undefined}>
        <AgentMark agent={agent} size={16} state={at ?? "idle"} />
        <span className="scene-quiet">{at === "done" ? "Finished" : "Working"}</span>
      </span>
    </span>
  );
}

/** An assistant asks from somewhere else, a chat here does the work, and it hears back. */
const assistants: Scene = {
  moments: [
    { name: "quiet", ms: 500, hand: null },
    { name: "asked", ms: 1100 },
    { name: "chat", ms: 1500 },
    { name: "fixed", ms: 2800 },
  ],
  still: "fixed",
  draw: ({ since }) => (
    <>
      <span className="scene-from" style={{ position: "absolute", left: 20, top: 12 }}>
        <BotMark bot="grok" size={28} />
        <In on={since("asked")} grows="0% 50%" className="scene-sheet scene-bubble">
          Fix the checkout total
        </In>
      </span>
      <In on={since("chat")} at={[84, 52, 256]} className="scene-sheet scene-chat-card">
        <AgentMark
          agent="claude-code"
          size={24}
          state={since("fixed") ? "done" : since("chat") ? "tool" : "idle"}
        />
        <span className="scene-grow">
          Fix the checkout total
          <span className="scene-quiet">storefront · on this computer</span>
        </span>
      </In>
      <In on={since("fixed")} from="right" at={[20, 112, 230]} className="scene-from">
        <BotMark bot="grok" size={28} />
        <span className="scene-sheet scene-bubble">Done. All 24 tests pass.</span>
      </In>
    </>
  ),
};

/** An agent here asks, the phone says so, and it goes on once it is answered from there. */
const phonePage: Scene = {
  moments: [
    { name: "asks", ms: 1000, hand: null },
    { name: "told", ms: 1200 },
    ...press("news"),
    { name: "opened", ms: 900 },
    { name: "goes-on", ms: 2400, hand: null },
  ],
  still: "told",
  draw: ({ since }) => (
    <>
      <Sheet at={[20, 18, 236]} className="scene-chat-card">
        <AgentMark agent="claude-code" size={24} state={since("goes-on") ? "tool" : "idle"} />
        <span className="scene-grow">
          Fix the checkout total
          <span className="scene-quiet">{since("goes-on") ? "Working" : "Needs you"}</span>
        </span>
      </Sheet>
      <span className="scene-phone" style={{ left: 280, top: 18 }}>
        {since("opened") ? <Lines widths={[60, 100, 82]} /> : <span />}
        <span className="scene-phone-foot">
          {since("opened") ? (
            <In on={since("goes-on")} from="small">
              <Chosen on />
            </In>
          ) : (
            <Logo size={26} />
          )}
        </span>
      </span>
      <In
        on={since("told") && !since("opened")}
        grows="100% 50%"
        hand="news"
        at={[56, 84, 212]}
        className="scene-sheet scene-chat-card"
      >
        <Logo size={24} />
        <span className="scene-grow">
          Fix the checkout total
          <span className="scene-quiet">Run pnpm test?</span>
        </span>
      </In>
    </>
  ),
};

/** A paired phone is allowed to choose the account. */
const deviceAccounts: Scene = {
  moments: [
    { name: "device", ms: 900, hand: null },
    ...press("allow", 700),
    { name: "allowed", ms: 700 },
    { name: "phone", ms: 2500, hand: null },
  ],
  still: "phone",
  draw: ({ since }) => (
    <>
      <Sheet at={[20, 27, 246, 102]} className="scene-device">
        <SettingRow
          mark={
            <span className="g-tile-mark">
              <Smartphone size={18} />
            </span>
          }
          name="Your phone"
          line="Connected now"
        />
        <SettingRow name="Saved Claude accounts" line="Switch accounts in a chat">
          <Switch on={since("allowed")} hand="allow" />
        </SettingRow>
      </Sheet>
      <span className="scene-phone" style={{ left: 280, top: 18 }}>
        <Lines widths={[60, 100, 82]} />
        <span className="scene-phone-foot">
          <In on={since("phone")} from="small">
            <AccountAvatar name="Work" peak={18} />
          </In>
        </span>
      </span>
    </>
  ),
};

export const AGENTS: Readonly<Record<string, Scene>> = {
  "chat-agent": chatAgent,
  "account-switch": accountSwitch,
  composer,
  speed,
  "saved-prompts": savedPrompts,
  "review-plans": reviewPlans,
  "chat-more": chatMore,
  customize,
  "rules-from-chats": rulesFromChats,
  "software-factory": softwareFactory,
  assistants,
  "phone-page": phonePage,
  "device-accounts": deviceAccounts,
};
