import { pageMeta } from "../meta";
import { Page } from "../ui";
import { Part } from "./parts";

export const meta = () =>
  pageMeta({
    title: "Compare coding agent apps · Ghost",
    description:
      "Compare how Ghost, T3 Code, Orca, Synara and Paseo handle worktrees, bots, remote work, review and other daily tasks.",
    path: "/compare",
  });

const sources = {
  "T3 Code": "https://github.com/pingdotgg/t3code/blob/main/docs/user/README.md",
  Orca: "https://github.com/stablyai/orca#readme",
  Synara: "https://github.com/Emanuele-web04/synara#readme",
  Paseo: "https://github.com/getpaseo/paseo#readme",
};
type Choice = readonly [string, string, keyof typeof sources, string, string?];
const work: readonly Choice[] = [
  [
    "Parallel work",
    "Give one task to several agents and compare their work.",
    "Paseo",
    "An agent can start other agents and message them.",
  ],
  [
    "Separate branches",
    "Start a chat in a new worktree.",
    "T3 Code",
    "Start a thread in a new worktree.",
  ],
  [
    "Conversation view",
    "Choose Chat or Terminal when starting work.",
    "Orca",
    "Switch an existing conversation between chat and a raw command line.",
  ],
  [
    "Review",
    "Open changes and ask a read-only side chat about the work.",
    "Orca",
    "Annotate individual lines of a diff and send the notes back.",
  ],
  [
    "Browser",
    "Keep a browser beside the chat and let the agent inspect the page.",
    "Synara",
    "Preview a page beside a thread and use WebMCP tools.",
  ],
  [
    "GitHub checks",
    "Let a chat work on a pull request for a limited number of attempts.",
    "Orca",
    "Send failing checks or review comments to an agent.",
  ],
];
const away: readonly Choice[] = [
  [
    "Mobile",
    "Pair an iPhone or use the remote page in a mobile browser.",
    "T3 Code",
    "Use the native iOS or Android app.",
    "https://github.com/pingdotgg/t3code#phone",
  ],
  [
    "Outside assistants",
    "Choose projects and permissions for each linked bot.",
    "Synara",
    "Connect a local MCP client and limit it to selected projects.",
    "https://github.com/Emanuele-web04/synara/blob/main/docs/external-mcp.md",
  ],
  [
    "Remote work",
    "Connect another computer running Ghost.",
    "Orca",
    "Connect over SSH or give a worktree its own cloud VM.",
  ],
  [
    "Extensions",
    "Review local programs, commands and chat triggers before enabling them.",
    "Paseo",
    "Install plugins that can add whole screens and change agent behavior.",
  ],
];

function Choices({ rows }: { readonly rows: readonly Choice[] }) {
  return (
    <table className="guide-comparison">
      <thead>
        <tr>
          <th scope="col">Task</th>
          <th scope="col">Ghost</th>
          <th scope="col">Another approach</th>
        </tr>
      </thead>
      <tbody>
        {rows.map(([name, ghost, other, approach, url]) => (
          <tr key={name}>
            <th scope="row">{name}</th>
            <td>{ghost}</td>
            <td>
              <a href={url ?? sources[other]}>{other}</a> {approach}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

export default function Compare() {
  return (
    <Page
      wide
      title="Compare coding apps."
      lead="For each task, see how Ghost works alongside one other app. Follow its name to the project’s own documentation."
    >
      <Part
        id="work"
        title="At your desk."
        lead={
          <p>
            Start with the work you do most often. The <a href="/features">feature directory</a>{" "}
            covers the rest of Ghost.
          </p>
        }
      >
        <Choices rows={work} />
      </Part>
      <Part
        id="connect"
        title="Beyond one window."
        lead={
          <p>
            See <a href="/bots">how to link a bot</a> or{" "}
            <a href="/from/conductor">bring a project from Conductor</a>.
          </p>
        }
      >
        <Choices rows={away} />
        <p>
          Checked on 30 December 2026.{" "}
          <a href="mailto:ghostade.support@gmail.com">Send a correction</a> if something has
          changed.
        </p>
      </Part>
    </Page>
  );
}
