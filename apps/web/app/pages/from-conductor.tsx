import { Glyph } from "../home/Glyph";
import { pageMeta } from "../meta";
import { Page } from "../ui";
import { Part, Row } from "./parts";

export const meta = () =>
  pageMeta({
    title: "Use a Conductor project in Ghost · Ghost",
    description:
      "Open an existing repository, bring in local agent history and keep your worktrees when you try Ghost.",
    path: "/from/conductor",
  });

export default function FromConductor() {
  return (
    <Page
      wide
      title="From Conductor to Ghost."
      lead="Try Ghost with one repository. You can leave the original workspace in place."
    >
      <Part
        id="prepare"
        title="Keep your work."
        lead={
          <p>
            Conductor says you can keep using it. Its{" "}
            <a href="https://www.conductor.build/announcement">announcement</a> also explains how to
            move a cloud workspace to your computer and export an archive.
          </p>
        }
      >
        <ul className="page-rows">
          <Row title="Find the folder" mark={<Glyph name="folder" />}>
            Locate the repository or worktree you want to use. For a cloud workspace, use Transfer
            to local in Conductor first.
          </Row>
          <Row title="Finish running tasks" mark={<Glyph name="pause" />}>
            Let any agent using that folder finish. Check the branch and save uncommitted changes
            before letting another agent edit it.
          </Row>
          <Row title="Keep a backup" mark={<Glyph name="file" />}>
            You can export your Conductor data from Account in Settings. Keep that archive for your
            records. Ghost reads local agent histories separately.
          </Row>
        </ul>
      </Part>
      <Part
        id="start"
        title="Open it in Ghost."
        lead={
          <p>
            <a href="/download">Install Ghost</a> and connect the coding agent you used in the
            original project.
          </p>
        }
      >
        <ul className="page-rows">
          <Row title="Add the project" mark={<Glyph name="plus" />}>
            Choose the existing folder in Ghost. If you have a separate checkout for each task,
            choose the worktree holding the branch you want.
          </Row>
          <Row title="Find earlier chats" mark={<Glyph name="compose" />}>
            In Settings, open Chats and choose Import chats. Review the conversations Ghost found
            for your agents. A session saved only inside another app may be unavailable.
          </Row>
          <Row title="Check the result" mark={<Glyph name="check" />}>
            Ask your agent to summarize the branch and list its changed files. Compare the result
            with the original workspace before you continue.
          </Row>
        </ul>
      </Part>
    </Page>
  );
}
