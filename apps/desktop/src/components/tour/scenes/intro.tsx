import { AgentMark, Ghost, Keycap } from "@ghost/ui/graphite";
import { Folder, MessageSquare, Plus, RefreshCw, Search, SquarePen } from "lucide-react";
import { FIRST_PROMPT } from "../../../lib/tour/stops";
import { commandKey } from "../../chat/Keys";
import {
  AgentName,
  Ask,
  Box,
  Carried,
  ChatRow,
  In,
  Lines,
  Menu,
  MenuRow,
  ProjectRow,
  press,
  Said,
  type Scene,
  Sheet,
  Turned,
  Typed,
  Working,
} from "./kit";

/** A folder is added, and its chats are there. */
const projects: Scene = {
  moments: [
    { name: "empty", ms: 500, hand: null },
    ...press("add"),
    { name: "folder", ms: 420 },
    { name: "chats", ms: 700 },
    ...press("chat"),
    { name: "open", ms: 2600 },
  ],
  still: "open",
  draw: ({ since }) => (
    <Sheet at={[52, 18, 256, 180]} className="scene-side">
      <span className="chat-section-label">
        Projects
        <span
          className="g-button g-button-ghost g-button-24 g-button-icon chat-section-action"
          data-hand="add"
        >
          <Plus size={14} />
        </span>
      </span>
      <In on={since("folder")} from="above">
        <ProjectRow name="storefront" />
      </In>
      <In on={since("chats")} from="above">
        <ChatRow title="Fix the checkout total" time="4m" on={since("open")} hand="chat" />
      </In>
      <In on={since("chats")} from="above" late={1}>
        <ChatRow title="Add search to the catalog" time="2h" />
      </In>
    </Sheet>
  ),
};

/** New chat is pressed, and the page of a new chat rises. */
const newChat: Scene = {
  moments: [
    { name: "chat", ms: 600, hand: null },
    ...press("new"),
    { name: "page", ms: 700 },
    { name: "ready", ms: 2900, hand: null },
  ],
  still: "ready",
  draw: ({ since }) => (
    <Sheet at={[16, 16, 364, 180]} className="scene-window">
      <span className="scene-window-side">
        <span className="g-button g-button-28 chat-nav-create" data-hand="new">
          <SquarePen size={14} />
          New chat
        </span>
        <Lines widths={[72, 88, 60, 80]} />
      </span>
      <span className="scene-window-pane">
        <In on={!since("page")} from="above" at={[16, 18, 200]}>
          <Lines widths={[46, 92, 80, 88, 34]} />
        </In>
        <In on={since("page")} at={[0, 12, 232]} className="scene-hero">
          <span>
            <Ghost calm small />
          </span>
          <span className="g-statement">New chat</span>
        </In>
        <In on={since("page")} late={2} at={[8, 94, 216, 90]} className="scene-box">
          <span className="scene-box-words">
            <Typed text="" on={false} />
            <Ask>What should the agent do?</Ask>
          </span>
        </In>
      </span>
    </Sheet>
  ),
};

/** The list of agents opens from the message box, and one of them is picked. */
const agents: Scene = {
  moments: [
    { name: "box", ms: 500, hand: null },
    ...press("agent"),
    { name: "menu", ms: 620 },
    ...press("codex", 520),
    { name: "picked", ms: 380 },
    { name: "done", ms: 2200, hand: null },
  ],
  still: "picked",
  draw: ({ since }) => (
    <>
      <Box
        at={[24, 76, 312]}
        controls={
          <span className="scene-pill" data-hand="agent">
            <Turned turned={since("picked")}>
              {[
                <AgentName key="claude" agent="claude-code" name="Claude Code" more />,
                <AgentName key="codex" agent="codex" name="Codex" more />,
              ]}
            </Turned>
          </span>
        }
      >
        <Ask>What should the agent do?</Ask>
      </Box>
      <Menu on={since("menu") && !since("done")} grows="78% 100%" at={[128, 12, 176]}>
        <MenuRow mark={<AgentMark agent="claude-code" size={18} />} chosen={!since("picked")}>
          Claude Code
        </MenuRow>
        <MenuRow mark={<AgentMark agent="codex" size={18} />} chosen={since("picked")} hand="codex">
          Codex
        </MenuRow>
        <MenuRow mark={<AgentMark agent="grok" size={18} />}>Grok Build</MenuRow>
      </Menu>
    </>
  ),
};

/** A prompt is typed and sent, and the agent sets to work and answers. */
const firstMessage: Scene = {
  moments: [
    { name: "empty", ms: 500, hand: null },
    { name: "typing", ms: 1350 },
    ...press("send"),
    { name: "sent", ms: 560, hand: null },
    { name: "working", ms: 1500 },
    { name: "answer", ms: 2600 },
  ],
  still: "answer",
  draw: ({ since }) => (
    <Sheet at={[16, 14, 328, 190]}>
      <In on={since("sent")} at={[0, 12, 312]} className="scene-mine">
        <Said>{FIRST_PROMPT}</Said>
      </In>
      <In on={since("working") && !since("answer")} at={[16, 54]}>
        <Working words="Reading package.json" agent="claude-code" />
      </In>
      <In on={since("answer")} at={[16, 50, 280]}>
        It starts in <span className="scene-code">src/main.ts</span>.
      </In>
      <Carried at={[10, 52, 308]} by={[0, since("sent") ? 34 : 0]}>
        <Box
          ready={since("typing") && !since("sent")}
          working={since("sent") && !since("answer")}
          hand="send"
          controls={<AgentName agent="claude-code" name="Claude Code" />}
        >
          <Ask gone={since("typing") && !since("sent")}>What should the agent do?</Ask>
          <In on={!since("sent")} from="above" at={[16, 12]}>
            <Typed text={FIRST_PROMPT} on={since("typing")} />
          </In>
        </Box>
      </Carried>
    </Sheet>
  ),
};

/** The two keys go down, Search opens, and a few letters are enough. */
const search: Scene = {
  moments: [
    { name: "keys", ms: 700, hand: null },
    { name: "down", ms: 260 },
    { name: "open", ms: 700 },
    { name: "typing", ms: 420 },
    { name: "found", ms: 2700 },
  ],
  still: "found",
  draw: ({ since, at }) => (
    <>
      <In on={!since("open")} from="small" at={[0, 0, 360, 168]} className="scene-middle">
        <span className="scene-keys" data-down={at("down") ? "" : undefined}>
          <Keycap>{commandKey()}</Keycap>
          <Keycap>K</Keycap>
        </span>
      </In>
      <In on={since("open")} from="small" at={[32, 16, 296, 180]} className="scene-sheet">
        <span className="scene-query">
          <Search size={16} />
          <span>
            <Typed text="check" on={since("typing")} />
            <Ask gone={since("typing")}>Search chats and actions</Ask>
          </span>
        </span>
        <span className="scene-results">
          <In on={!since("found")} from="above" at={[8, 0, 280]}>
            <MenuRow mark={<MessageSquare size={14} />}>Add search to the catalog</MenuRow>
          </In>
          <Carried at={[8, 30, 280]} by={[0, since("found") ? -30 : 0]}>
            <span className="scene-result" data-on={since("found") ? "" : undefined}>
              <MenuRow mark={<MessageSquare size={14} />}>Fix the checkout total</MenuRow>
            </span>
          </Carried>
          <Carried at={[8, 60, 280]} by={[0, since("found") ? -30 : 0]}>
            <MenuRow mark={<RefreshCw size={14} />}>Check for updates</MenuRow>
          </Carried>
          <In on={!since("found")} at={[8, 90, 280]}>
            <MenuRow mark={<Folder size={14} />}>Open a folder</MenuRow>
          </In>
        </span>
      </In>
    </>
  ),
};

export const INTRO: Readonly<Record<string, Scene>> = {
  projects,
  "new-chat": newChat,
  agents,
  "first-message": firstMessage,
  search,
};
