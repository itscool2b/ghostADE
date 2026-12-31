import { AGENT_NAMES } from "./agents.ts";
import { FEATURE_NAMES } from "./feature-names.ts";
import type { Diagram } from "./home/FeatureDiagram";
import type { GlyphName } from "./home/Glyph";
import { FREE_FOR_NOW } from "./remote-access.ts";

type Feature = { id: string; title: string; icon: GlyphName; copy: string };
export type Group = { id: Diagram; label: string; title: string; entries: Feature[] };

function feature(id: string, title: string, icon: GlyphName, copy: string): Feature {
  return { id, title, icon, copy };
}

/** Bookmarked tools share their name with the links elsewhere on the page. */
function linked(id: keyof typeof FEATURE_NAMES, icon: GlyphName, copy: string): Feature {
  return feature(id, FEATURE_NAMES[id], icon, copy);
}

export const GROUPS: Group[] = [
  {
    id: "agents",
    label: "Agents",
    title: "Choose who takes the next turn.",
    entries: [
      feature(
        "fast-mode",
        "Fast mode",
        "sliders",
        "Switch speed beside the model when the agent supports it. Check the cost before choosing a faster response.",
      ),
      feature(
        "side-chat",
        "Side chat",
        "panel",
        "Ask about the conversation with a model and thinking level of your choice. The side chat can read the context but cannot edit files.",
      ),
      feature(
        "saved-prompts",
        "Saved prompts",
        "compose",
        "Keep a prompt for one project or use it across chats. Fill in its blanks and read the message before you send it.",
      ),
      feature(
        "added-agents",
        "Other ACP agents",
        "terminal",
        "Add an agent that speaks the Agent Client Protocol. Choose whether Ghost may start it while you’re away.",
      ),
      feature(
        "sign-ins",
        "Your agents and subscriptions",
        "key",
        `Use your own sign-ins for ${AGENT_NAMES.slice(0, -1).join(", ")} and ${AGENT_NAMES.at(-1)}.`,
      ),
      feature(
        "agent-setup",
        "Agent setup",
        "gear",
        "See which agents Ghost found, which need a sign-in and which have updates. Install supported agents from Settings.",
      ),
      feature(
        "demo",
        "Local demo",
        "play",
        "Try a scripted chat on your computer before you install an agent or connect a subscription.",
      ),
      feature(
        "models",
        "Models and thinking",
        "sliders",
        "Choose from the models your agent offers and adjust how much time it spends reasoning.",
      ),
      feature(
        "planning",
        "Plan and build",
        "file",
        "Edit a plan from Codex, ask for changes, then choose the agent and model to build it.",
      ),
      linked(
        "handoffs",
        "flow",
        "Switch agents in the same chat. Preview the handoff or undo the switch before you send the next message.",
      ),
      feature(
        "switch-timing",
        "Switch after a turn",
        "replay",
        "Let the current agent finish or stop it now. Take queued messages to the next agent or clear them.",
      ),
      feature(
        "accounts",
        "Claude accounts",
        "key",
        "Choose a saved Claude sign-in for one chat and keep your other chats on their own accounts.",
      ),
      feature(
        "limits",
        "Usage limits",
        "replay",
        "Check Claude Code and Codex usage. Let Ghost switch to another saved Claude account when you hit a limit.",
      ),
      linked(
        "queue",
        "compose",
        "Send a correction while the agent works if it supports steering, or queue a follow-up for the next turn.",
      ),
      feature(
        "queued-messages",
        "Edit the queue",
        "pencil",
        "Rewrite, reorder or remove pending messages, even while Ghost sets up a new branch.",
      ),
      feature(
        "context",
        "Session details",
        "panel",
        "Check how much of the context window the agent has used and which version is running in this chat.",
      ),
      feature(
        "attachments",
        "File previews",
        "file",
        "Paste or drop up to eight files into a message. Zoom in on images or preview text from PDFs and Word documents.",
      ),
      feature(
        "steps",
        "Tool results",
        "search",
        "Expand a step to inspect its output or images. Failed calls stay visible when you fold the rest.",
      ),
    ],
  },
  {
    id: "projects",
    label: "Projects",
    title: "Work on separate branches.",
    entries: [
      feature(
        "loose-chats",
        "Chats without a project",
        "folder",
        "Start typing without choosing a folder. Ghost keeps the chat’s files together so you can move the work into a project later.",
      ),
      feature(
        "chat-import",
        "Import chats",
        "open",
        "Choose folders and conversations your agents already keep on this computer. Review what Ghost found before bringing it in.",
      ),
      feature(
        "beside",
        "Two chats side by side",
        "panel",
        "Open a second chat beside the first. Each keeps its own draft and agent.",
      ),
      feature(
        "snooze",
        "Set a chat aside",
        "bell",
        "Choose when to bring a chat back or return to it early from the sidebar.",
      ),
      feature(
        "open-project",
        "Open or clone",
        "folder",
        "Drop in a local folder or clone a Git repository, then start the first chat in that project.",
      ),
      feature(
        "project-folders",
        "Project folders",
        "open",
        "Keep related folders in one project. Choose where a chat starts or move it to another folder.",
      ),
      linked(
        "worktrees",
        "branch",
        "Give each chat a separate folder and branch so agents can edit the same project in parallel.",
      ),
      feature(
        "branch-start",
        "Starting branch",
        "fork",
        "Fetch the latest branch from the remote or start from your local copy. Review the starting commit and bring local edits along.",
      ),
      feature(
        "worktree-setup",
        "Worktree setup",
        "terminal",
        "Save setup steps for a new worktree. Ghost holds queued messages until the commands succeed.",
      ),
      feature(
        "recovery",
        "Worktree recovery",
        "replay",
        "Find folders left behind after an interrupted setup. Review the branch and files before restoring a worktree.",
      ),
      feature(
        "instructions",
        "Agent instructions",
        "file",
        "Share one AGENTS.md or write a file per agent. Review who reads each file and copy instructions into new worktrees.",
      ),
      linked(
        "memory",
        "file",
        "Give every chat the project brief and a list of notes. Let agents update them, review edits and undo changes.",
      ),
      linked(
        "secrets",
        "lock",
        "Set environment variables for project chats. Ghost seals secrets locally, but those agents can read them.",
      ),
      feature(
        "activity",
        "Project activity",
        "changes",
        "Compare time spent, lines changed and tokens used across a project’s chats.",
      ),
      feature(
        "dashboard",
        "Dashboard",
        "board",
        "See which chats are running, which are done and which need an answer from you.",
      ),
      feature(
        "chat-search",
        "Search conversations",
        "search",
        "Find a message across chats with Ctrl+K or Command+K on Mac. Open the conversation to pick up the work.",
      ),
      feature(
        "archive",
        "Archived chats",
        "folder",
        "Pin a chat to keep it handy. Restore archived conversations, including those waiting for automatic deletion.",
      ),
    ],
  },
  {
    id: "automation",
    label: "Automation",
    title: "Give several agents one goal.",
    entries: [
      feature(
        "chat-schedules",
        "Scheduled chats",
        "replay",
        "Set a time for a chat to run a prompt. Review its next run or pause it in Automations.",
      ),
      linked(
        "coordination",
        "fork",
        "Turn on Software Factory in Settings under Experiments. A coordinator splits your goal into tasks and gives each worker a branch.",
      ),
      feature(
        "task-board",
        "Task board",
        "board",
        "Move tasks from To do through Review to Done. Keep notes, tags and the pull request with each assignment.",
      ),
      feature(
        "routing",
        "Task routing",
        "flow",
        "Pick a model for design, another for code and a third for review. Let Ghost balance cost and quality for the rest.",
      ),
      feature(
        "routing-limits",
        "Routing limits",
        "sliders",
        "Choose which agents the router can use and have it skip accounts close to their limits.",
      ),
      feature(
        "worker-context",
        "Shared context",
        "file",
        "Start workers with the project brief, open tasks and decisions. Keep reference files in Context with their revision history.",
      ),
      feature(
        "decisions",
        "Decision log",
        "check",
        "Record a decision once for all workers. See the coordinator’s notes separately and withdraw a decision if plans change.",
      ),
      feature(
        "reports",
        "Worker reports",
        "board",
        "Open a worker’s chat from its assignment. The coordinator gets the report or the error if the task failed.",
      ),
      feature(
        "steering",
        "Change direction",
        "compose",
        "Tell the coordinator what changed. It can redirect a worker mid-task or queue a revision for later.",
      ),
      feature(
        "routines",
        "Routines",
        "replay",
        "Ask the coordinator to check open pull requests every hour. Routines run on your computer while Ghost is open.",
      ),
      feature(
        "webhooks",
        "Webhooks",
        "bell",
        "Turn a new GitHub issue or a failed build into a task through Remote access. The agent asks before edits and commands.",
      ),
      feature(
        "overnight",
        "Overnight tasks",
        "pause",
        "Queue work from your iPhone or assistant for 1 to 6 a.m. on your computer. Keep it awake with Remote access on.",
      ),
      feature(
        "second-review",
        "Second agent review",
        "search",
        "Give a task from your iPhone or assistant its own branch. Ghost asks a second agent to review the diff if one is ready.",
      ),
      feature(
        "pull-request-alerts",
        "Pull request alerts",
        "bell",
        "With GitHub CLI signed in, get updates on checks, reviews and merges for tasks sent from your phone or assistant.",
      ),
    ],
  },
  {
    id: "tools",
    label: "Development",
    title: "Run commands beside the chat.",
    entries: [
      linked(
        "tui",
        "panel",
        "Switch to your agent’s own terminal interface and return to the same chat. Choose which view opens by default.",
      ),
      feature(
        "terminal",
        "Built-in terminal",
        "terminal",
        "Open a shell in the chat’s folder to run tests or start a development server below the conversation.",
      ),
      feature(
        "agent-terminal",
        "Agent commands",
        "terminal",
        "Follow the output of a command the agent started. Type into its tab or stop the command and its child processes.",
      ),
      feature(
        "run-command",
        "Saved run command",
        "play",
        "Start a worktree’s saved command, then open the running app in the browser beside the chat.",
      ),
      linked(
        "tasks",
        "board",
        "Check on commands and subagents above the message box while you keep working.",
      ),
      feature(
        "plugins",
        "Plugins and MCP servers",
        "gear",
        "Open Customize to manage plugins, skills and Model Context Protocol servers through each agent’s own tools.",
      ),
      feature(
        "browser",
        "Built-in browser",
        "globe",
        "Open a local preview or a live site beside the agent. Use the same page to try a fix and mark what needs work.",
      ),
      feature(
        "browser-tools",
        "Browser controls",
        "pick",
        "Let agents navigate, click and inspect the page in your chat. Review the browser tools they use in Settings.",
      ),
      feature(
        "browser-data",
        "Browsing data",
        "lock",
        "Choose whether to save passwords and browsing history. Clear the browser’s data from Settings.",
      ),
      feature(
        "split-view",
        "Split view",
        "panel",
        "Drag the browser divider or adjust it with the arrow keys. Double-click to give both sides equal space.",
      ),
      feature(
        "palette",
        "Command palette",
        "command",
        "Find an action by name and see its keyboard shortcut. Open this chat’s instructions or launch Software Factory.",
      ),
    ],
  },
  {
    id: "review",
    label: "Testing and review",
    title: "Check the result.",
    entries: [
      feature(
        "project-checks",
        "Project checks",
        "check",
        "Save commands you trust. Run them on request or after an agent changes files. Choose how many times to send a failure back.",
      ),
      feature(
        "pulls",
        "Pull requests and issues",
        "changes",
        "Read pull requests across projects or start a chat from an issue.",
      ),
      feature(
        "until-green",
        "Fix failing checks",
        "replay",
        "Ask Ghost to watch a pull request and let the agent try to fix failed checks on its branch.",
      ),
      linked(
        "annotate",
        "pick",
        "Point to an element in the browser beside your chat. Send your note, a screenshot and the HTML together.",
      ),
      linked(
        "phone",
        "phone",
        "Try your app in an Android emulator or, on a Mac, an iPhone simulator alongside your chat.",
      ),
      feature(
        "android-setup",
        "Device setup",
        "gear",
        "Set up the Android SDK and emulator from Ghost. On a Mac, check which iPhone and iOS version Xcode can run.",
      ),
      feature(
        "device-control",
        "Device controls",
        "screen",
        "Tap, swipe, type and rotate the device. Watch the agent try the same flow and capture a screenshot for review.",
      ),
      feature(
        "usb-testing",
        "USB testing",
        "phone",
        "Connect an Android phone with USB debugging. Choose it for one chat and decide whether the agent can control it.",
      ),
      linked("games", "play", "Have an agent play your game and inspect the frames it sees."),
      linked(
        "diffs",
        "changes",
        "Read the diff, comment on a line and send your review to the agent. Revert individual changes or entire files when it stops.",
      ),
      feature(
        "change-scope",
        "Review by turn",
        "search",
        "Compare files with an earlier turn, then ask the agent to review what changed since that message.",
      ),
      feature(
        "checkpoints",
        "Automatic checkpoints",
        "replay",
        "See what a turn changed on disk. Preview the files you can restore from an automatic checkpoint.",
      ),
      feature(
        "history",
        "Chat history",
        "fork",
        "Rewind to an earlier message, edit it or start a new conversation from that point to try another approach.",
      ),
    ],
  },
  {
    id: "remote",
    label: "Remote access",
    title: "Answer from your phone.",
    entries: [
      feature(
        "bot-permissions",
        "Bot permissions",
        "shield",
        "Limit each bot to selected projects, pause its access or see what it did. Approving agent requests and publishing work have separate controls.",
      ),
      feature(
        "bot-steering",
        "Steer from an assistant",
        "compose",
        "Ask a linked assistant to steer a running chat, queue a follow-up or stop the work.",
      ),
      feature(
        "computers",
        "Other computers",
        "screen",
        "Connect to another computer running Ghost and open a chat there from this window.",
      ),
      feature(
        "connections",
        "Ghost account",
        "screen",
        `Create a free Ghost account in the desktop app to connect. ${FREE_FOR_NOW}`,
      ),
      feature(
        "pairing",
        "Phone and browser",
        "phone",
        "Pair Ghost for iPhone or a browser with your computer using a one-time code. The session is encrypted end to end.",
      ),
      feature(
        "inbox",
        "iPhone inbox",
        "board",
        "See who needs an answer, which step is running and what finished today. Switch between paired computers.",
      ),
      feature(
        "remote-chat",
        "Remote chat",
        "compose",
        "Start a chat, follow the work live, queue a question or stop the agent from a paired device.",
      ),
      feature(
        "requests",
        "Remote approvals",
        "check",
        "Inspect a command, allow it once or decline it. On iPhone, you can require Face ID to approve a request.",
      ),
      feature(
        "remote-models",
        "Remote handoff",
        "flow",
        "Change agents, models or thinking levels. Allow a device to select saved Claude accounts while the tokens stay on your computer.",
      ),
      feature(
        "remote-changes",
        "Changes on iPhone",
        "changes",
        "Read the last turn’s diff or review a whole branch on your phone. Check the pull request and its GitHub checks.",
      ),
      feature(
        "remote-screen",
        "Screen preview",
        "screen",
        "Open Screen on iPhone to see the browser or test device beside a desktop chat. The picture refreshes every few seconds.",
      ),
      feature(
        "photos",
        "Photo attachments",
        "phone",
        "Send a photo from your iPhone camera or library to a chat. Ghost removes the location before sending it.",
      ),
      feature(
        "remote-memory",
        "Project brief on iPhone",
        "pencil",
        "Update the brief that every project chat receives. If it changed on your computer, choose which version to keep.",
      ),
      feature(
        "push-alerts",
        "Phone notifications",
        "bell",
        "Choose which chats can notify your iPhone about requests, completed turns, failed work and task updates.",
      ),
      feature(
        "devices",
        "Device access",
        "shield",
        "Check the light beside the desktop bell to see who’s connected. Remove a paired device from Remote access at any time.",
      ),
      feature(
        "assistants",
        "Linked assistants",
        "flow",
        "Choose Grok Bot, Muse, Instinct, Hermes or OpenClaw. Copy the instructions on its card, then approve the link in Ghost.",
      ),
      feature(
        "local-assistants",
        "Local assistant tools",
        "terminal",
        "Connect an assistant on the same computer through Ghost’s local MCP server. Its calls to Ghost bypass the relay.",
      ),
      feature(
        "callbacks",
        "Assistant callbacks",
        "bell",
        "Have Ghost tell a linked assistant when its task finishes or needs an answer, so you can respond there.",
      ),
    ],
  },
  {
    id: "preferences",
    label: "Preferences",
    title: "Make Ghost your own.",
    entries: [
      feature(
        "disk-space",
        "Disk space",
        "gear",
        "Measure chat storage, clear old agent logs and reclaim room left by deleted chats.",
      ),
      feature(
        "setup",
        "First launch",
        "gear",
        "Choose your first project and agent, then add mobile tools or link an assistant. Replay setup later from Settings.",
      ),
      feature(
        "guided-tour",
        "Interactive tour",
        "pick",
        "Practice five actions without sending a prompt or starting an agent. Return to the tour to see what’s new.",
      ),
      feature(
        "defaults",
        "New chat defaults",
        "sliders",
        "Set the agent, model, thinking level and autonomy for new chats. Adjust them later in the conversation.",
      ),
      feature(
        "permissions",
        "Permissions",
        "shield",
        "Choose when an agent needs to ask before editing a file or running a command.",
      ),
      feature(
        "notifications",
        "Desktop notifications",
        "bell",
        "Choose alerts and sounds for work that needs you. Open the bell for agent updates and changes to project memory.",
      ),
      feature(
        "background",
        "Background work",
        "play",
        "Keep Ghost running after you close its window, and the computer awake for overnight tasks. When you quit, Ghost names the chats that stop.",
      ),
      feature(
        "profiles",
        "Local profiles",
        "folder",
        "Switch between existing profiles on this computer. Each keeps its own projects, chats and drafts.",
      ),
      linked(
        "dictation",
        "compose",
        "Dictate an editable draft on your computer, and keep the words when you switch chats. English is built in, with a larger model for 24 more languages.",
      ),
      linked(
        "aloud",
        "speaker",
        "Listen to a finished reply with a local English voice. Preview voices in Settings before choosing one.",
      ),
      linked(
        "canvas",
        "pencil",
        "Sketch a layout while you talk and send the drawing with your message.",
      ),
      linked(
        "colorways",
        "sliders",
        "Choose light or dark, or let Ghost follow your computer. Adjust the text size and motion for each profile.",
      ),
      feature(
        "shortcuts",
        "Settings and shortcuts",
        "command",
        "Search Settings by the name of a control. Keep your current draft open while you check a keyboard shortcut.",
      ),
      feature(
        "storage",
        "Local storage",
        "lock",
        "Use the desktop app without a Ghost account. Chats and projects stay on your computer. Agents still contact their own providers.",
      ),
      feature(
        "retention",
        "Chat retention",
        "replay",
        "Change the default ten-day archive delay. Choose whether Ghost ever deletes automatically archived chats.",
      ),
      feature(
        "app-updates",
        "App updates",
        "up",
        "Let Ghost check for signed updates. Before it restarts, it names the work that stops and lets a commit finish.",
      ),
      feature(
        "diagnostics",
        "Diagnostics",
        "search",
        "Find your Ghost version, operating system and startup diagnostics in About when you need help.",
      ),
    ],
  },
];

/** These fragments already lead to the agent picker and the remote access demo on the homepage. */
export function directoryId(id: string) {
  return id === "agents" || id === "remote" || id === "pairing" ? `feature-${id}` : id;
}

/** A second reading order follows one task across the groups. Each destination appears once. */
const WORKFLOW = [
  // Start a project and open its first preview.
  "setup",
  "open-project",
  "loose-chats",
  "chat-import",
  "project-folders",
  "beside",
  "branch-start",
  "worktrees",
  "worktree-setup",
  "secrets",
  "run-command",
  "browser",
  "annotate",
  // Review edits, restore a branch and check the installation.
  "diffs",
  "change-scope",
  "checkpoints",
  "project-checks",
  "pulls",
  "until-green",
  "recovery",
  "diagnostics",
  "app-updates",
  "guided-tour",
  "demo",
  "agent-setup",
  "added-agents",
  "sign-ins",
  // Run a command, leave it working and get the review on a phone.
  "tui",
  "shortcuts",
  "palette",
  "terminal",
  "agent-terminal",
  "tasks",
  "background",
  "overnight",
  "second-review",
  "remote-changes",
  "pull-request-alerts",
  "push-alerts",
  // Follow up on the work and find the conversation again.
  "inbox",
  "remote-chat",
  "photos",
  "attachments",
  "canvas",
  "dictation",
  "aloud",
  "notifications",
  "dashboard",
  "activity",
  "context",
  "history",
  "chat-search",
  "snooze",
  "archive",
  "retention",
  "storage",
  "disk-space",
  // Connect the browser, agent tools and external events.
  "browser-data",
  "browser-tools",
  "split-view",
  "games",
  "steps",
  "plugins",
  "local-assistants",
  "assistants",
  "bot-permissions",
  "bot-steering",
  "callbacks",
  "routines",
  "saved-prompts",
  "chat-schedules",
  "webhooks",
  // Pair a device, test the app and decide what to allow.
  "connections",
  "computers",
  "pairing",
  "devices",
  "remote-screen",
  "device-control",
  "phone",
  "android-setup",
  "usb-testing",
  "permissions",
  "requests",
  // Give the next agent context and guide a team through the plan.
  "remote-memory",
  "instructions",
  "memory",
  "handoffs",
  "planning",
  "coordination",
  "task-board",
  "worker-context",
  "decisions",
  "reports",
  "steering",
  "queue",
  "queued-messages",
  "switch-timing",
  // Switch accounts, choose models and save preferences for the next project.
  "remote-models",
  "accounts",
  "limits",
  "routing-limits",
  "routing",
  "models",
  "fast-mode",
  "side-chat",
  "defaults",
  "colorways",
  "profiles",
];

const features = new Map(
  GROUPS.flatMap(({ entries }) => entries.map((item) => [item.id, item] as const)),
);
const following = new Map(WORKFLOW.map((id, i) => [id, WORKFLOW[(i + 1) % WORKFLOW.length]]));

export function relatedFeature(id: string) {
  const target = following.get(id);
  const next = target && features.get(target);
  if (!next) throw new Error(`Missing related feature for ${id}`);
  return next;
}
