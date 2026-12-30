/**
 * The tour's stops, as data. The ghost flies to each in turn and a card shows what it is, says it,
 * and where that is safe asks you to do it on the real control.
 *
 * The rule (owner, 22 November 2026): every feature with a UI joins the tour in the same pull
 * request. To add a stop, put `data-tour="<id>"` on the real control and add its entry here, in
 * the order the tour should visit it, and draw its scene (components/tour/scenes). A profile records
 * the stops it has seen by id, so an update that adds a stop offers a short flight of only the new
 * ones. Never rename an id: a renamed stop is a new one to everybody.
 *
 * `scripts/check-tour.mjs` flies every stop and fails when a target is missing; it also fails
 * when a control of the sidebar or of the chat's header has neither a stop nor a line in
 * `NOT_TOURED`, so a new button cannot ship unnoticed.
 */

/** Where a stop's control lives: always in the window, on the New chat page, or in an open chat. */
export type TourPlace = "window" | "new-chat" | "chat";

/** Which side of its control the ghost stands on, where there is room; the card is beyond it. */
export type TourSide = "right" | "left" | "above" | "below";

/** The introduction stands on its own. Every other stop belongs to one optional topic. */
export const TOUR_TOPICS = [
  { id: "intro", title: "Introduction", detail: "Your project and first prompt" },
  { id: "agents", title: "Agents", detail: "Accounts, handoffs, instructions" },
  { id: "tools", title: "Tools", detail: "Browser, terminal, files, reviews" },
  { id: "organize", title: "Organizing", detail: "Projects, archives, preferences" },
] as const;
export type TourTopic = (typeof TOUR_TOPICS)[number]["id"];

/**
 * What a stop asks you to do, on the real control. Keys stand in brackets: `[mod]` is Command on a
 * Mac and Ctrl elsewhere. The tour goes on once it is done, and Next goes on without it. Nothing
 * asked for here may send a message, start an agent or change what a person made: what counts as
 * done, and what is put back after, is in components/tour/tries.ts.
 */
export interface TourTry {
  readonly ask: string;
  /** What to do after that, where it takes two steps. */
  readonly next?: string;
}

export interface TourStop {
  /** The control's `data-tour` value and the name saved once seen: lowercase, digits, dashes. */
  readonly id: string;
  readonly topic: TourTopic;
  /** The button that leads to it, where its own control is not on screen (or has no name). */
  readonly target?: string;
  readonly place: TourPlace;
  readonly side: TourSide;
  readonly title: string;
  readonly body: string;
  readonly try?: TourTry;
  /**
   * Shown only while this experiment is on (Settings > Experiments): a profile without it is
   * neither offered the stop nor flown to it, and is offered it once it turns the experiment on.
   */
  readonly experiment?: "software-factory";
}

/** What the tour writes in New chat to show how a first prompt goes, with a project or without. */
export const FIRST_PROMPT = "What can you do here?";

export const TOUR_STOPS: readonly TourStop[] = [
  {
    id: "projects",
    topic: "intro",
    place: "window",
    side: "right",
    title: "Projects and chats",
    body: "Add a folder with the plus here. Open its name to see the project, or use the plus beside it to start a chat.",
  },
  {
    id: "new-chat",
    topic: "intro",
    place: "window",
    side: "right",
    title: "Start a chat",
    body: "Write a message and send it right away. Choose a project below it or leave No folder selected. In Local mode, Add a folder shares other folders with supported agents.",
    try: { ask: "Press New chat." },
  },
  {
    id: "agents",
    topic: "intro",
    place: "new-chat",
    side: "left",
    title: "Choose an agent",
    body: "Pick one agent, or add up to two more to compare results in separate folders.",
    try: { ask: "Open the list of agents.", next: "Pick one, or press [Esc] to keep yours." },
  },
  {
    id: "first-message",
    topic: "intro",
    place: "new-chat",
    side: "left",
    title: "Write your first prompt",
    body: `Try asking “${FIRST_PROMPT}” Use the plus to add files or paste an image. Sending creates the chat and starts the agent.`,
    try: { ask: "Change the words if you like, then press [Enter]. Nothing is sent." },
  },
  {
    id: "search",
    topic: "intro",
    place: "window",
    side: "right",
    title: "Find a chat or command",
    body: "Search across conversations or type the name of an action. Press Ctrl+K to open Search, or Command+K on a Mac.",
    // Both halves at once: Search is a dialog and lies over this card.
    try: { ask: "Press [mod] [K], then [Esc] to close it." },
  },
  {
    id: "chat-agent",
    topic: "agents",
    place: "chat",
    side: "above",
    title: "Hand a chat to another agent",
    body: "Choose another agent here. Ghost gives it a summary so it can pick up where the last agent left off.",
  },
  {
    id: "account-switch",
    topic: "agents",
    place: "chat",
    side: "above",
    title: "Switch accounts",
    body: "Check usage and choose a saved Claude account for this chat and new chats. If Claude is working, it switches after the turn ends.",
  },
  {
    id: "composer",
    topic: "agents",
    place: "chat",
    side: "above",
    title: "Guide an agent at work",
    body: "Choose a model or dictate a message here. While the agent works, Steer puts it into the running turn and nothing stops. Queue keeps it for the next turn.",
  },
  {
    id: "saved-prompts",
    target: "composer",
    topic: "agents",
    place: "chat",
    side: "above",
    title: "Use a saved prompt",
    body: "Choose a prompt from the plus menu or type / to find it by name. Press Tab to fill each blank. Save your own message from the same menu.",
  },
  {
    id: "speed",
    target: "composer",
    topic: "agents",
    place: "chat",
    side: "above",
    title: "Choose how fast an agent answers",
    body: "When a model offers faster answers, the bolt beside it changes speed. Check the cost under Speed in the model menu. New chat offers the same choices before you send.",
  },
  {
    id: "review-plans",
    topic: "agents",
    place: "chat",
    side: "above",
    title: "Review a plan",
    body: "Choose Plan if your agent supports it. Expand the plan to read a section, accept it or ask for changes.",
  },
  {
    id: "chat-more",
    topic: "agents",
    place: "chat",
    side: "below",
    title: "Session details",
    body: "Open More to check how much context the agent has used, see its version and find session controls.",
  },
  {
    id: "customize",
    topic: "agents",
    place: "window",
    side: "right",
    title: "Customize your agents",
    body: "Manage plugins and MCP servers in the agent’s own interface. Edit instructions and project memory here too.",
  },
  {
    id: "rules-from-chats",
    topic: "agents",
    target: "customize",
    place: "window",
    side: "right",
    title: "Rules from your chats",
    body: "In Settings under Instructions, press Look for rules. An agent finds what you keep repeating, and you choose which rules to add.",
  },
  {
    id: "software-factory",
    topic: "agents",
    place: "window",
    side: "right",
    title: "Software Factory",
    body: "Give the project coordinator a task. Follow each worker’s progress and send changes in the coordinator chat.",
    experiment: "software-factory",
  },
  {
    id: "assistants",
    topic: "agents",
    place: "window",
    side: "right",
    title: "Link an assistant",
    body: "In Settings under Remote access, link Grok Bot, Hermes, OpenClaw, Instinct or Muse. Copy its instructions, approve the connection and choose what it can do. Its access page lets you schedule a brief or let agents ask the bot questions.",
  },
  {
    id: "phone-page",
    topic: "agents",
    target: "settings",
    place: "window",
    side: "right",
    title: "Hear from your agents",
    body: "Pair a phone, a tablet or another computer in Settings under Remote access. There, turn on notifications to know when an agent needs you.",
  },
  {
    id: "device-accounts",
    topic: "agents",
    target: "settings",
    place: "window",
    side: "right",
    title: "Allow remote account changes",
    body: "Paired devices can send chat images. Choosing saved Claude accounts is off until you allow it for each device under Settings > Remote access > Devices.",
  },
  {
    id: "chat-view",
    topic: "tools",
    place: "chat",
    side: "below",
    title: "Chat or Terminal",
    body: "Switch between Ghost’s conversation and the agent’s own terminal interface. You can switch back at any time.",
    try: { ask: "Press Terminal.", next: "Press Chat to come back." },
  },
  {
    id: "open-beside",
    target: "chat-more",
    topic: "tools",
    place: "chat",
    side: "below",
    title: "Two chats side by side",
    body: "Choose Open beside to see a second conversation. Click a chat to type there, or drag the divider to give it more room.",
  },
  {
    id: "side-chat",
    topic: "tools",
    place: "chat",
    side: "below",
    title: "Ask in a side chat",
    body: "Choose a model to read the chat and its files without changing them. Add an answer to your message when you want to share it.",
    try: { ask: "Open Side chat." },
  },
  {
    id: "browser",
    topic: "tools",
    place: "chat",
    side: "below",
    title: "Annotate a page",
    body: "Open the browser and choose Annotate. Pick an element and add a note to send it with a screenshot and details.",
    try: { ask: "Press the globe." },
  },
  {
    id: "browser-divider",
    topic: "tools",
    target: "browser",
    place: "chat",
    side: "below",
    title: "Resize the browser",
    body: "Drag the divider beside the browser or focus it and use the left and right arrow keys. Double-click it for an even split.",
  },
  {
    id: "device",
    topic: "tools",
    place: "chat",
    side: "below",
    title: "Test a mobile app",
    body: "Open an Android emulator, an iPhone simulator on a Mac or a phone connected by cable. You and the agent can both use it.",
  },
  {
    id: "game",
    topic: "tools",
    place: "chat",
    side: "below",
    title: "Play and review a game",
    body: "In a game project, play beside the chat. Point out a problem or send the last 15 seconds of play to the agent.",
  },
  {
    id: "terminal",
    topic: "tools",
    place: "chat",
    side: "below",
    title: "Open a shell",
    body: "Run commands in the chat’s folder. When the agent opens a shell, you can follow its output, type into it or stop it.",
    try: { ask: "Press the button to open a shell." },
  },
  {
    id: "run",
    topic: "tools",
    place: "chat",
    side: "below",
    title: "Run a project",
    body: "Start the command saved for this worktree, such as its development server.",
  },
  {
    id: "changes",
    topic: "tools",
    place: "chat",
    side: "below",
    title: "Review changes",
    body: "View the files the agent changed. Comment on a line, send a review or revert a change.",
  },
  {
    id: "tool-results",
    topic: "tools",
    place: "chat",
    side: "below",
    title: "Check a tool’s result",
    body: "Failed calls stay visible in a folded list. Expand a call to inspect output and image previews. For a failed turn, use Retry when available.",
  },
  {
    id: "read-aloud",
    topic: "tools",
    place: "chat",
    side: "above",
    title: "Listen to a reply",
    body: "The speaker under a reply reads it aloud on this computer. Choose a voice in Settings.",
  },
  {
    id: "attachments",
    topic: "tools",
    place: "chat",
    side: "above",
    title: "Attach and preview files",
    body: "Choose, paste or drop up to eight files into a message. Zoom in on images or preview text from PDFs and Word documents before sending.",
  },
  {
    id: "no-folder",
    topic: "organize",
    place: "new-chat",
    side: "below",
    title: "Chats without a folder",
    body: "Choose No folder for an empty folder just for this chat. Under Chats, use its menu to see the files, make a project or move the conversation into a project.",
  },
  {
    id: "project-page",
    topic: "organize",
    place: "window",
    side: "right",
    title: "Open a project",
    body: "Select a project name for activity and chats. The arrow beside it opens variables, secrets and project settings.",
  },
  {
    id: "project-checks",
    topic: "organize",
    target: "project-page",
    place: "window",
    side: "right",
    title: "Run project checks",
    body: "Add trusted commands in Project settings. Run them after changes or on demand. Open Checks in a chat to review failures, ask for a fix or save pictures of a local page.",
  },
  {
    id: "archived-chats",
    topic: "organize",
    place: "window",
    side: "right",
    title: "Archived and snoozed chats",
    body: "Find old conversations here, including any marked for deletion. A chat you set aside from its menu waits beside them, under Snoozed, and comes back at its time or when it needs you.",
  },
  {
    id: "dashboard",
    topic: "organize",
    place: "window",
    side: "right",
    title: "Dashboard",
    body: "See which chats need your reply, which are working and which have finished. Open Pull requests below to review GitHub checks and start a chat from a GitHub or Linear issue.",
  },
  {
    id: "schedules",
    topic: "organize",
    target: "automations",
    place: "window",
    side: "right",
    title: "Put work on a schedule",
    body: "Have an agent start every morning, on chosen days or every few hours, while Ghost is open. Each run is a chat you can read later.",
  },
  {
    id: "automations",
    topic: "organize",
    place: "window",
    side: "right",
    title: "Automate a task",
    body: "Start work from an event such as a new GitHub issue or a failed build. A webhook sends the task to your agent.",
  },
  {
    id: "notifications",
    topic: "organize",
    place: "window",
    side: "right",
    title: "Check notifications",
    body: "The bell collects agent updates, changes to project memory and other items that need your attention.",
  },
  {
    id: "settings",
    topic: "organize",
    place: "window",
    side: "right",
    title: "Settings",
    body: "Manage agents, updates and remote access. The light beside the bell shows who’s connected. Replay this tour under General.",
  },
  {
    id: "quick",
    topic: "organize",
    target: "settings",
    place: "window",
    side: "right",
    title: "Start a chat from anywhere",
    body: "Turn on Quick window in Settings under General. Use its shortcut in any app to write, dictate or attach a picture of the screen. Enter sends the message.",
  },
  {
    id: "command-line",
    topic: "organize",
    target: "settings",
    place: "window",
    side: "right",
    title: "Use Ghost in a terminal",
    body: "In Settings under Terminal, turn on the ghost command so local programs can control this profile’s chats. You can allow your agents to use it separately.",
  },
  {
    id: "extensions",
    topic: "organize",
    target: "settings",
    place: "window",
    side: "right",
    title: "Add local extensions",
    body: "Turn on Extensions under Experiments to add commands or run a program when a chat finishes. Install only programs you trust. They run with your computer permissions.",
  },
  {
    id: "computers",
    topic: "organize",
    target: "settings",
    place: "window",
    side: "right",
    title: "Use your other computers",
    body: "In Settings > Remote access > Computers, add a computer that runs Ghost. It gets a row in this sidebar, and its chats open here.",
  },
  {
    id: "themes",
    topic: "organize",
    place: "window",
    side: "right",
    title: "Change the appearance",
    body: "Choose Light or Dark in Settings under Appearance, or have Ghost follow your computer.",
  },
  {
    id: "chat-cleanup",
    topic: "organize",
    target: "settings",
    place: "window",
    side: "right",
    title: "Clean up chat history",
    body: "In Settings under Chats, import past conversations or choose when to archive quiet ones. Under Data & privacy, measure chat storage and clear old logs.",
  },
];

/**
 * Controls of the sidebar and the chat's header that the tour leaves out on purpose, each with
 * why. Keyed by the control's `data-testid`, else its accessible name.
 */
export const NOT_TOURED: Readonly<Record<string, string>> = {
  "project-fold": "The Projects stop names the folder that folds a project.",
  "project-new-chat": "The Projects stop names the plus that starts a chat in a project.",
  "project-menu": "The project page stop names the arrow beside the project name.",
  "loose-fold":
    "The stop on chats without a folder says what stands under it; it folds as Projects does.",
  "Collapse sidebar": "Its name and shortcut say all there is to it.",
  "Expand sidebar": "Its name and shortcut say all there is to it.",
  "app-update-start": "Shown only while a newer Ghost is on offer, and it says what it does.",
  "remote-light": "The Settings stop explains the light and who is connected.",
  "computers-fold":
    "The stop on other computers says where they stand; a heading folds as Projects does.",
};

/** What the tour offers before a flight. */
export interface TourOffer {
  readonly kind: "intro" | "more";
  readonly stops: readonly TourStop[];
}

/**
 * The tour asked for from outside the chats. Settings asks for the list of its chapters. What's new
 * names one, and that begins at its first stop, whatever the profile has seen or walked of it.
 */
export interface TourRequest {
  readonly id: string;
  readonly topic?: TourTopic;
}

/** What the tour offers itself for, once (lib/once.ts): the window opened, or setup ended. */
export interface TourOccasion {
  /** The ghost flies in from there before it asks. */
  readonly fromSetup: boolean;
}

export const WINDOW_OPENED: TourOccasion = { fromSetup: false };

/**
 * The stops a flight can visit: those in an open chat only when there is a chat, and an
 * experiment's only while it is on.
 */
export function reachable(
  stops: readonly TourStop[],
  hasChat: boolean,
  factory = false,
): readonly TourStop[] {
  return stops.filter(
    (stop) =>
      (stop.place !== "chat" || hasChat) && (stop.experiment !== "software-factory" || factory),
  );
}

/**
 * What to offer a profile that has seen `seen`: nothing once it has seen every stop it can be
 * shown, the introduction when it has seen none, and otherwise the stops it has not met. A stop
 * inside a chat waits until there is a chat to show it in, and an experiment's until it is on.
 */
export function tourOffer(
  seen: readonly string[],
  hasChat: boolean,
  factory = false,
): TourOffer | null {
  const met = new Set(seen);
  const stops = reachable(TOUR_STOPS, hasChat, factory).filter((stop) => !met.has(stop.id));
  if (stops.length === 0) return null;
  const known = TOUR_STOPS.some((stop) => met.has(stop.id));
  return known
    ? { kind: "more", stops }
    : { kind: "intro", stops: stops.filter((stop) => stop.topic === "intro") };
}

/** The offer's words. */
export function offerWords(offer: TourOffer): {
  readonly title: string;
  readonly body: string;
  readonly take: string;
} {
  if (offer.kind === "intro")
    return {
      title: "Take a quick tour?",
      body: "Five stops, and you try each one yourself. Nothing is sent and no agent starts.",
      take: "Take the tour",
    };
  const count = offer.stops.length;
  return {
    // Several stops are not counted out: a chat may lack some of them (a browser, Run), and
    // those are passed.
    title: count === 1 ? "One more thing to see" : "More to see",
    body:
      count === 1
        ? `${offer.stops[0]?.title ?? "A new stop"} joined the tour since you last took it.`
        : "See the features that are new to your tour. You can stop at any time.",
    take: "Show me",
  };
}

/**
 * What a flight records once it is over. Finished to its end, the stops it reached and the ones
 * it had to pass (a control this chat does not have); a stop it never got to stays new. Stopped
 * early or declined, everything: the person said no, so nothing is offered again.
 */
export function seenAfter(
  outcome: "finished" | "stopped" | "declined",
  visited: readonly string[],
): readonly string[] {
  return outcome === "finished" ? visited : TOUR_STOPS.map((stop) => stop.id);
}
