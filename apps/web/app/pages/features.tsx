import { AGENT_NAMES } from "../agents";
import { FEATURE_NAMES } from "../feature-names";
import { type Diagram, FeatureDiagram } from "../home/FeatureDiagram";
import { Glyph, type GlyphName } from "../home/Glyph";
import { ProductTour } from "../home/ProductTour";
import { pageMeta } from "../meta";
import { FREE_FOR_NOW } from "../remote-access";
import { Arrow, Page, SectionLink } from "../ui";
import { Part, Row } from "./parts";
import { Index } from "./rail";

export const meta = () =>
  pageMeta({
    title: "Features · Ghost ADE",
    description:
      "Explore agent handoffs, parallel worktrees, Software Factory, browser and mobile testing, code review and remote access in Ghost.",
    path: "/features",
  });

type Feature = { id: string; title: string; icon: GlyphName; copy: string };
type Group = { id: Diagram; label: string; title: string; entries: Feature[] };

/** A feature that has a shortcut from the home page. */
function linked(id: keyof typeof FEATURE_NAMES, icon: GlyphName, copy: string): Feature {
  return { id, title: FEATURE_NAMES[id], icon, copy };
}

const GROUPS: Group[] = [
  {
    id: "agents",
    label: "Agents",
    title: "Choose who takes the next turn.",
    entries: [
      {
        id: "sign-ins",
        title: "Your agents and subscriptions",
        icon: "key",
        copy: `Use your own sign-ins for ${AGENT_NAMES.slice(0, -1).join(", ")} and ${AGENT_NAMES.at(-1)}.`,
      },
      {
        id: "planning",
        title: "Plan and build",
        icon: "file",
        copy: "Review a plan from Codex, ask for changes and let Claude Code build it. You choose who does each part.",
      },
      linked(
        "handoffs",
        "flow",
        "Switch agents mid-chat. Preview what the next agent will see before you send your message.",
      ),
      {
        id: "models",
        title: "Models and thinking",
        icon: "sliders",
        copy: "Pick a model and adjust how much time it spends thinking, where the agent supports it.",
      },
      {
        id: "limits",
        title: "Usage limits",
        icon: "replay",
        copy: "When you hit a limit, continue with another agent or a different Claude account.",
      },
      linked(
        "queue",
        "compose",
        "Correct an agent while it works or queue a follow-up for its next turn.",
      ),
    ],
  },
  {
    id: "projects",
    label: "Projects",
    title: "Work on separate branches.",
    entries: [
      linked(
        "worktrees",
        "branch",
        "Give each chat a separate folder and branch so agents can edit the same project in parallel.",
      ),
      linked(
        "memory",
        "file",
        "Share notes across the project’s chats. Review what an agent wrote and undo its edits.",
      ),
      linked(
        "secrets",
        "lock",
        "Set variables for all chats in a project. Ghost seals secrets locally, but those agents can read them.",
      ),
      {
        id: "activity",
        title: "Project activity",
        icon: "folder",
        copy: "Compare time spent, lines changed and tokens used across a project’s chats.",
      },
      {
        id: "dashboard",
        title: "Dashboard",
        icon: "board",
        copy: "See which chats are running, which are done and which need an answer from you.",
      },
    ],
  },
  {
    id: "automation",
    label: "Automation",
    title: "Give several agents one goal.",
    entries: [
      linked(
        "coordination",
        "fork",
        "Turn on Software Factory in Settings under Experiments. A coordinator splits your goal into tasks and gives each worker a branch.",
      ),
      {
        id: "routing",
        title: "Task routing",
        icon: "flow",
        copy: "Assign a model to each kind of work or let Ghost choose based on cost and quality.",
      },
      {
        id: "reports",
        title: "Worker reports",
        icon: "board",
        copy: "Follow tasks on the board. Read each worker’s report and request a revision in the coordinator chat.",
      },
      {
        id: "routines",
        title: "Routines",
        icon: "replay",
        copy: "Ask the coordinator to check open pull requests every hour. Routines run while Ghost is open.",
      },
      {
        id: "webhooks",
        title: "Webhooks",
        icon: "bell",
        copy: "Connect a GitHub event or a failed build to a task in a project through Remote access.",
      },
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
        "Switch to your agent’s own terminal interface and return to the same chat.",
      ),
      {
        id: "terminal",
        title: "Built-in terminal",
        icon: "terminal",
        copy: "Run tests or start a development server below the chat. Type into a running command or stop it.",
      },
      linked(
        "tasks",
        "board",
        "Check on commands and subagents above the message box while you keep working.",
      ),
      {
        id: "plugins",
        title: "Plugins and MCP servers",
        icon: "gear",
        copy: "Open an agent’s own tools from Customize to manage its plugins and MCP servers.",
      },
      {
        id: "palette",
        title: "Command palette",
        icon: "command",
        copy: "Find an action by name and see its keyboard shortcut.",
      },
    ],
  },
  {
    id: "review",
    label: "Testing and review",
    title: "Check the result.",
    entries: [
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
      linked("games", "play", "Have an agent play your game and inspect the frames it sees."),
      linked(
        "diffs",
        "changes",
        "Read changes line by line, leave a comment and revert a change or a whole file when the agent stops.",
      ),
      {
        id: "history",
        title: "Chat history",
        icon: "replay",
        copy: "Find an earlier message, rewind the conversation or start a new chat from that point.",
      },
    ],
  },
  {
    id: "remote",
    label: "Remote access",
    title: "Answer from your phone.",
    entries: [
      {
        id: "pairing",
        title: "Phone and browser",
        icon: "phone",
        copy: "Pair Ghost for iPhone or a browser with your computer using a one-time code. The session is encrypted end to end.",
      },
      {
        id: "requests",
        title: "Remote approvals",
        icon: "check",
        copy: "Read the command an agent wants to run. Allow it once or decline it from your phone.",
      },
      {
        id: "assistants",
        title: "Linked assistants",
        icon: "flow",
        copy: "Give an MCP assistant permission to send tasks and read results. You can remove its link at any time.",
      },
      {
        id: "connections",
        title: "Connections",
        icon: "screen",
        copy: `Create a free Ghost account in the desktop app to connect. ${FREE_FOR_NOW}`,
      },
    ],
  },
  {
    id: "preferences",
    label: "Preferences",
    title: "Make Ghost your own.",
    entries: [
      linked(
        "dictation",
        "compose",
        "Speak your message. Ghost turns it into text on your computer.",
      ),
      linked("aloud", "speaker", "Listen to a reply with a voice that runs locally."),
      linked(
        "canvas",
        "pencil",
        "Sketch a layout while you talk and send the drawing with your message.",
      ),
      linked(
        "colorways",
        "sliders",
        "Preview Ghost’s six colorways, Gruvbox and the agent themes in light and dark.",
      ),
      {
        id: "permissions",
        title: "Permissions",
        icon: "shield",
        copy: "Choose when an agent needs to ask before editing a file or running a command.",
      },
      {
        id: "storage",
        title: "Local storage",
        icon: "lock",
        copy: "The desktop app needs no account. Ghost keeps projects and chats on your computer. Agents still contact their own providers.",
      },
    ],
  },
];

const STOPS = GROUPS.map(({ id, label }) => ({ id, label }));

export default function FeaturesPage() {
  return (
    <Page
      wide
      title="Features."
      lead="Plan with one agent, build with another and review their work in Ghost."
    >
      <Index id="sections" label="Feature groups" summary="Jump to a section" stops={STOPS}>
        {GROUPS.map(({ id, title, entries }) => (
          <Part key={id} id={id} title={title} lead={<FeatureDiagram name={id} />}>
            <ul className="page-rows">
              {entries.map(({ id, title, icon, copy }) => (
                <Row key={id} id={id} title={title} mark={<Glyph name={icon} />}>
                  <p>{copy}</p>
                </Row>
              ))}
            </ul>
            <SectionLink className="index-return text-link" href="#sections">
              Back to sections <Arrow direction="up-right" />
            </SectionLink>
          </Part>
        ))}
      </Index>
      <ProductTour />
    </Page>
  );
}
