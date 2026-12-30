import { listen } from "@tauri-apps/api/event";
import { ChevronRight } from "lucide-react";
import { type ReactNode, useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import {
  type ChatCheckStatus,
  type CheckInput,
  type CheckRun,
  type CheckState,
  commands,
  type ProjectSummary,
  type UntilGreen,
} from "../../bindings";
import { errorMessage } from "../../lib/errors";
import { formatDuration } from "../../lib/format";
import { inTauri, settle } from "../../lib/ipc";
import type { TerminalPanels } from "../../lib/terminalPanel";
import { Modal } from "../chat/Modal";
import { RowMenu } from "../RowMenu";
import { Select } from "../Select";
import { Card, Fold, Notice, Row, Section, Switch } from "../settings/SettingsRow";
import { CheckCamera, CheckPhoto } from "./CheckCamera";
import "./project-checks.css";

const states: Record<CheckState, string> = {
  running: "Running",
  waiting: "Waiting",
  passed: "Passed",
  failed: "Failed",
  timed_out: "Timed out",
  stopped: "Stopped",
};
const running = (run: CheckRun) => run.state === "running" || run.state === "waiting";
const button = "g-button g-button-outline g-button-28";
const primary = "g-button g-button-primary";
const openForReview = (run: CheckRun) => run.reason === "command";

function useChecks<T>(read: () => Promise<T>, enabled = true) {
  const [data, set] = useState<T | null>(null);
  const [error, fail] = useState("");
  const [busy, working] = useState(false);
  const version = useRef(0);
  const refresh = useCallback(async () => {
    const at = ++version.current;
    try {
      const fresh = await read();
      if (at === version.current) set(fresh);
    } catch (err) {
      if (at === version.current) fail(errorMessage(err));
    }
  }, [read]);
  useEffect(() => {
    if (!enabled || !inTauri()) return;
    let active = true;
    const stop = listen("ghost-checks-changed", () => {
      if (active) void refresh();
    }).catch(() => undefined);
    void refresh();
    return () => {
      active = false;
      version.current++;
      void stop.then((off) => off?.());
    };
  }, [refresh, enabled]);
  async function act(change: () => Promise<unknown>) {
    if (busy) return false;
    working(true);
    fail("");
    try {
      await change();
      await refresh();
      return true;
    } catch (err) {
      fail(errorMessage(err));
      return false;
    } finally {
      working(false);
    }
  }
  return { data, busy, act, error, refresh };
}

/** Sidebar state deliberately excludes commands and their captured output. */
export function useCheckStanding(active: boolean): ReadonlyMap<string, ChatCheckStatus> {
  const read = useCallback(() => settle(commands.checksStanding()), []);
  const { data } = useChecks(read, active);
  return useMemo(() => new Map((data ?? []).map((row) => [row.chat_id, row])), [data]);
}

function CheckTime({ start }: { readonly start: number }) {
  const [now, set] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => set(Date.now());
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, []);
  return now === null ? null : <> · {formatDuration(now - start)}</>;
}

/** The newest run attributed to each turn. Manual runs without a turn stay in Checks. */
export function turnCheckRows(
  chat: string,
  runs: readonly CheckRun[],
  inspect: (id: string) => void,
): ReadonlyMap<string, ReactNode> {
  const rows = new Map<string, ReactNode>();
  for (const run of runs) {
    if (run.chat_id !== chat || !run.turn_id) continue;
    const count = run.results.filter((result) => result.state === "passed").length;
    const detail = [
      openForReview(run) ? "Review check changes" : `Checks ${states[run.state].toLowerCase()}`,
      run.results.find((result) => result.state === "running")?.name,
      run.results.length
        ? `${count} of ${run.results.length}${run.state === "passed" ? "" : " passed"}`
        : null,
      run.ended_at !== null ? formatDuration(run.ended_at - run.started_at) : null,
    ]
      .filter(Boolean)
      .join(" · ");
    rows.set(
      run.turn_id,
      <div className="chat-segment chat-worked">
        <button
          type="button"
          className="chat-worked-toggle"
          data-testid="turn-checks"
          aria-haspopup="dialog"
          onClick={() => inspect(run.id)}
        >
          <span>
            {detail}
            {run.state === "running" && run.ended_at === null ? (
              <CheckTime start={run.started_at} />
            ) : null}
          </span>
          <ChevronRight size={14} aria-hidden="true" className="chat-worked-chevron" />
        </button>
        {run.picture ? <CheckPhoto key={run.id} id={run.id} size={run.picture} /> : null}
      </div>,
    );
  }
  return rows;
}

/** One read and one subscription per open conversation, independent of transcript length. */
export function useTurnChecks(chat: string, active: boolean, inspect: (id: string) => void) {
  const read = useCallback(() => settle(commands.chatChecks(chat)), [chat]);
  const { data } = useChecks(read, active);
  return useMemo(
    () => (data?.length ? turnCheckRows(chat, data, inspect) : undefined),
    [chat, data, inspect],
  );
}

function Result({
  run,
  chat,
  act,
  busy,
  historical = false,
  terminals,
  onClose,
}: {
  readonly historical?: boolean;
  readonly terminals?: TerminalPanels | null;
  readonly onClose?: () => void;
  readonly run: CheckRun;
  readonly chat?: string;
  readonly busy: boolean;
  readonly act: (change: () => Promise<unknown>) => Promise<boolean>;
}) {
  const [opened, open] = useState(false);
  const [output, show] = useState<string[]>([]);
  const [error, fail] = useState("");
  const question = openForReview(run);
  useEffect(() => {
    if (!opened) return;
    // A run can finish while its output is open. Read the final lines too.
    void run.state;
    let live = true;
    void settle(commands.checksOutput(run.id)).then(
      (lines) => {
        if (live) show(lines);
      },
      (err) => {
        if (live) fail(errorMessage(err));
      },
    );
    return () => {
      live = false;
    };
  }, [opened, run.id, run.state]);
  const again = () =>
    void act(() =>
      settle(
        chat
          ? commands.runChatChecks(chat, run.id)
          : commands.runProjectChecks(run.project_id, null, run.id),
      ),
    );
  const fix = chat && !run.sent && (run.state === "failed" || run.state === "timed_out");
  return (
    <Section
      title={question ? "Review changes" : states[run.state]}
      note={run.note}
      action={
        historical ? null : running(run) ? (
          <button
            className={button}
            type="button"
            disabled={busy}
            onClick={() => void act(() => settle(commands.stopChecks(run.id)))}
          >
            Stop
          </button>
        ) : (
          <button
            className={button}
            type="button"
            disabled={busy || Boolean(question && !run.changed?.parts.length)}
            onClick={again}
          >
            {question ? "Allow and run" : "Run again"}
          </button>
        )
      }
    >
      <Card>
        {run.changed?.parts.map((part) => (
          <Row
            key={part.what}
            title={part.what}
            detail={
              part.was || part.now ? (
                <span className="check-lines">
                  {[part.was && `Before · ${part.was}`, part.now && `Now · ${part.now}`]
                    .filter(Boolean)
                    .join("\n")}
                </span>
              ) : (
                "The file changed. Review it in the project before allowing this run."
              )
            }
          />
        ))}
        {run.changed?.more ? (
          <Row
            title={`${run.changed.more} other changes`}
            detail="Check the remaining changes in the project before running."
          />
        ) : null}
        {run.results.map((result) => (
          <Row
            key={result.check_id}
            title={result.name}
            detail={result.command}
            badge={
              <span>
                {states[result.state]}
                {result.exit_code !== null ? ` · ${result.exit_code}` : ""}
              </span>
            }
          >
            {chat && result.terminal_id && terminals?.commandTab(chat, result.terminal_id) ? (
              <button
                type="button"
                className={button}
                onClick={() => {
                  if (result.terminal_id && terminals.showCommand(chat, result.terminal_id))
                    onClose?.();
                }}
              >
                Show in terminal
              </button>
            ) : null}
          </Row>
        ))}
        {run.picture ? (
          <Row title="Page after checks">
            <CheckPhoto key={run.id} id={run.id} size={run.picture} />
          </Row>
        ) : null}
        {question ? null : (
          <Row title="Output" detail={run.sent ? "Sent back to the agent." : undefined}>
            <button
              type="button"
              className={button}
              aria-expanded={opened}
              onClick={() => open(!opened)}
            >
              {opened ? "Hide" : "Show"}
            </button>
          </Row>
        )}
        {opened ? (
          <div className="check-log">{error || output.join("\n") || "No output yet."}</div>
        ) : null}
        {fix && !historical ? (
          <Row title="Send the failure to this chat" detail="The agent gets the end of the output.">
            <button
              className={button}
              type="button"
              disabled={busy}
              onClick={() => void act(() => settle(commands.fixChecks(chat, run.id)))}
            >
              Ask to fix
            </button>
          </Row>
        ) : null}
      </Card>
    </Section>
  );
}

/** Settings search and a project's own page open the same controls. */
export function ChecksSetting({ projects }: { readonly projects?: readonly ProjectSummary[] }) {
  const [id, select] = useState("");
  const choices = projects?.filter((project) => !project.loose && project.folders.length) ?? [];
  if (!choices.length)
    return (
      <Row title="Project checks" detail="Add a project to choose tests and build commands." />
    );
  const picked = choices.find((project) => project.id === id);
  return (
    <>
      <Row
        title="Project checks"
        detail="Choose the tests and build commands to run after changes."
      >
        <Select
          className="g-select settings-control settings-select"
          aria-label="Project checks"
          data-testid="settings-project-checks"
          disabled={!inTauri()}
          value={picked?.id ?? ""}
          face={picked?.name ?? "Choose a project"}
          onChange={(event) => select(event.currentTarget.value)}
        >
          {choices.map((project) => (
            <option key={project.id} value={project.id}>
              {project.name}
            </option>
          ))}
        </Select>
      </Row>
      {picked ? (
        <Modal title={picked.name} size="md" onClose={() => select("")}>
          <ProjectChecks key={picked.id} project={picked} />
        </Modal>
      ) : null}
    </>
  );
}

export function ProjectChecks({ project }: { readonly project: ProjectSummary }) {
  const id = useId();
  const read = useCallback(() => settle(commands.projectChecks(project.id)), [project.id]);
  const { data: page, error, busy, act } = useChecks(read);
  const [draft, edit] = useState<CheckInput | null>(null);
  const [remove, review] = useState<string | null>(null);
  const change = (part: Partial<CheckInput>) => {
    if (draft) edit({ ...draft, ...part });
  };
  if (!page)
    return error ? (
      <Section title="Checks">
        <Notice tone="warning">{error}</Notice>
      </Section>
    ) : null;
  function start(values: Partial<CheckInput> = {}) {
    edit({
      id: null,
      name: "",
      command: "",
      folder_id: project.folders[0]?.id ?? null,
      automatic: false,
      limit_minutes: page?.limit_minutes ?? 10,
      ...values,
    });
  }
  const suggestion = draft
    ? page.suggestions.find((s) => s.folder_id === draft.folder_id && s.command === draft.command)
    : null;
  const canAdd = page.checks.length < page.max_checks;
  function move(at: number, by: number) {
    const ids = page?.checks.map((check) => check.id) ?? [];
    const value = ids[at];
    if (!value || !ids[at + by]) return;
    ids.splice(at, 1);
    ids.splice(at + by, 0, value);
    void act(() => settle(commands.orderChecks(project.id, ids)));
  }
  const problem = error ? <Notice tone="warning">{error}</Notice> : null;
  return (
    <>
      <Section
        title="Checks"
        note="Ghost runs these commands on your computer with your permissions, including on code an agent just wrote."
        action={
          <button
            type="button"
            className={button}
            data-testid="new-project-check"
            disabled={busy || !canAdd}
            onClick={() => start()}
          >
            Add check
          </button>
        }
      >
        <Card>
          {page.checks.map((check, at) => (
            <Row
              key={check.id}
              title={check.name}
              detail={[
                check.command,
                check.automatic ? "After changes" : "On request",
                check.last ? states[check.last.state] : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              <RowMenu
                label={`Options for ${check.name}`}
                disabled={busy}
                items={[
                  {
                    label: "Run",
                    onSelect: () =>
                      void act(() => settle(commands.runProjectChecks(project.id, check.id, null))),
                  },
                  {
                    label: "Edit",
                    onSelect: () =>
                      start({
                        id: check.id,
                        name: check.name,
                        command: check.command,
                        folder_id: check.folder_id,
                        automatic: check.automatic,
                        limit_minutes: check.limit_minutes,
                      }),
                  },
                  { label: "Move up", disabled: at === 0, onSelect: () => move(at, -1) },
                  {
                    label: "Move down",
                    disabled: at === page.checks.length - 1,
                    onSelect: () => move(at, 1),
                  },
                  { label: "Remove", danger: true, onSelect: () => review(check.id) },
                ]}
              />
            </Row>
          ))}
          {!page.checks.length && !page.suggestions.length ? (
            <Row
              title="No checks yet"
              detail="Add a test or build command to try it here or in a chat."
            />
          ) : null}
          {canAdd
            ? page.suggestions.map((s) => (
                <Row
                  key={s.folder_id + s.command}
                  title={s.name}
                  detail={`${s.command} · ${s.from}`}
                >
                  <button
                    type="button"
                    className={button}
                    disabled={busy}
                    onClick={() =>
                      start({ name: s.name, command: s.command, folder_id: s.folder_id })
                    }
                  >
                    Review
                  </button>
                </Row>
              ))
            : null}
          {page.checks.length ? (
            <>
              <Row
                title="Send failures back"
                detail="Let the agent try again after an automatic check fails."
              >
                <Select
                  className="g-select"
                  aria-label="Send failures back"
                  disabled={busy}
                  value={String(page.send_back)}
                  onChange={(event) => {
                    const attempts = Number(event.currentTarget.value);
                    void act(() => settle(commands.setChecksRule(project.id, attempts)));
                  }}
                >
                  {Array.from({ length: page.max_send_back + 1 }, (_, i) => i).map((i) => (
                    <option key={i} value={i}>
                      {i === 0 ? "Never" : i === 1 ? "Once" : `${i} times`}
                    </option>
                  ))}
                </Select>
              </Row>
              <Row title="Run all checks" detail="Run each command in its project folder.">
                <button
                  type="button"
                  className={button}
                  disabled={busy || Boolean(page.run && running(page.run))}
                  onClick={() =>
                    void act(() => settle(commands.runProjectChecks(project.id, null, null)))
                  }
                >
                  Run
                </button>
              </Row>
            </>
          ) : null}
        </Card>
        {!draft && !remove ? problem : null}
      </Section>
      {page.run ? <Result run={page.run} key={page.run.id} act={act} busy={busy} /> : null}
      {draft ? (
        <Modal
          title={draft.id ? "Edit check" : "Add check"}
          onClose={() => {
            if (!busy) edit(null);
          }}
        >
          <form
            className="remote-form"
            onSubmit={(event) => {
              event.preventDefault();
              void act(() => settle(commands.saveCheck(project.id, draft))).then((ok) => {
                if (ok) edit(null);
              });
            }}
          >
            <label className="settings-field" htmlFor={`${id}name`}>
              Name
              <input
                id={`${id}name`}
                required
                className="g-input"
                value={draft.name}
                onChange={(e) => change({ name: e.currentTarget.value })}
              />
            </label>
            <label className="settings-field" htmlFor={`${id}cmd`}>
              Command
              <input
                required
                id={`${id}cmd`}
                className="g-input"
                value={draft.command}
                onChange={(e) => change({ command: e.currentTarget.value })}
              />
            </label>
            {suggestion?.runs ? (
              <Fold summary={`What ${suggestion.from} runs`}>
                <code className="check-lines">{suggestion.runs}</code>
              </Fold>
            ) : null}
            {project.folders.length > 1 ? (
              <label className="settings-field" htmlFor={`${id}path`}>
                Folder
                <Select
                  id={`${id}path`}
                  className="g-select"
                  value={draft.folder_id ?? ""}
                  onChange={(e) => change({ folder_id: e.currentTarget.value })}
                >
                  {project.folders.map((folder) => (
                    <option key={folder.id} value={folder.id}>
                      {folder.display_name}
                    </option>
                  ))}
                </Select>
              </label>
            ) : null}
            <label className="settings-field" htmlFor={`${id}time`}>
              Time limit in minutes
              <input
                required
                type="number"
                id={`${id}time`}
                className="g-input"
                min={1}
                max={page.max_limit_minutes}
                value={draft.limit_minutes || ""}
                onChange={(e) => change({ limit_minutes: Number(e.currentTarget.value) })}
              />
            </label>
            <Row
              title="Run after changes"
              detail="Ghost will run this with your permissions after an agent changes files."
            >
              <Switch
                label="Run after changes"
                checked={draft.automatic}
                disabled={busy}
                onChange={(automatic) => change({ automatic })}
              />
            </Row>
            {problem}
            <div className="g-dialog-actions">
              <button type="button" className="g-button" disabled={busy} onClick={() => edit(null)}>
                Cancel
              </button>
              <button
                className={primary}
                disabled={busy || !draft.name.trim() || !draft.command.trim()}
                type="submit"
              >
                Save check
              </button>
            </div>
          </form>
        </Modal>
      ) : null}
      {remove ? (
        <Modal title="Remove this check?" onClose={() => review(null)}>
          <p>Ghost will stop the check if it is running.</p>
          {problem}
          <div className="g-dialog-actions">
            <button type="button" className="g-button" onClick={() => review(null)}>
              Cancel
            </button>
            <button
              type="button"
              disabled={busy}
              className="g-button g-button-danger"
              onClick={() =>
                void act(() => settle(commands.removeCheck(project.id, remove))).then((ok) => {
                  if (ok) review(null);
                })
              }
            >
              Remove
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

export function ChatChecks({
  chat,
  onClose,
  runId,
  terminals,
}: {
  readonly terminals?: TerminalPanels | null;
  readonly runId?: string;
  readonly chat: string;
  readonly onClose: () => void;
}) {
  const read = useCallback(() => settle(commands.chatChecks(chat)), [chat]);
  const { data: runs, error, act, busy } = useChecks(read);
  const [watch, setWatch] = useState<UntilGreen | null>(null);
  const [ready, setReady] = useState(false);
  const [selected, inspect] = useState(runId);
  const latest = runs?.at(-1);
  const current = !selected || latest?.id === selected;
  useEffect(() => {
    let live = true;
    void settle(commands.chatsUntilGreen()).then(
      (rows) => {
        if (live) {
          setWatch(rows.find((row) => row.chat_id === chat)?.until_green ?? null);
          setReady(true);
        }
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [chat]);
  useEffect(() => {
    if (current && latest?.needs) void settle(commands.checksSeen(chat)).catch(() => {});
  }, [chat, current, latest?.needs]);
  // Opening a particular turn must not start a different command, clear the latest
  // alert or offer to send an older failure back to a chat that has since moved on.
  if (!current) {
    const past = runs?.find((row) => row.id === selected);
    return (
      <Modal title="Checks for this turn" size="md" onClose={onClose}>
        {past ? (
          <Result
            historical
            key={past.id}
            run={past}
            chat={chat}
            terminals={terminals}
            onClose={onClose}
            act={act}
            busy={busy}
          />
        ) : (
          <p>{error || (runs ? "This run is no longer available." : "Loading checks…")}</p>
        )}
        <div className="g-dialog-actions">
          <button className="g-button" type="button" onClick={onClose}>
            Close
          </button>
          {latest ? (
            <button className={button} type="button" onClick={() => inspect(undefined)}>
              Latest checks
            </button>
          ) : null}
        </div>
      </Modal>
    );
  }
  const run = async (change: () => Promise<unknown>) => {
    const ok = await act(change);
    if (ok) inspect(undefined);
    return ok;
  };
  const watching = watch?.state === "watching" || watch?.state === "working";
  return (
    <Modal title="Checks" size="md" onClose={onClose}>
      {error ? <Notice tone="warning">{error}</Notice> : null}
      {latest ? (
        <Result
          key={latest.id}
          run={latest}
          chat={chat}
          terminals={terminals}
          onClose={onClose}
          act={run}
          busy={busy}
        />
      ) : (
        <p>Run the commands saved in this project’s settings against this chat’s files.</p>
      )}
      <CheckCamera chat={chat} />
      <Section title="Pull request">
        <Card>
          <Row
            title="Keep working until checks pass"
            detail={
              watch?.says ??
              "Ghost can send failures to the agent, commit fixes and push them to this pull request’s branch."
            }
          >
            <Switch
              label="Keep working until checks pass"
              disabled={busy || !ready}
              checked={watching}
              onChange={(on) =>
                void act(async () => {
                  const next = await settle(commands.keepUntilGreen(chat, on));
                  setWatch(next);
                })
              }
            />
          </Row>
          {watch ? (
            <Row
              title={`${watch.repository} #${watch.number}`}
              detail={`${watch.branch} · ${watch.tries} of ${watch.most} attempts`}
            />
          ) : null}
        </Card>
      </Section>
      <div className="g-dialog-actions">
        <button className="g-button" type="button" onClick={onClose}>
          Close
        </button>
        {!latest || (!running(latest) && !openForReview(latest)) ? (
          <button
            className={primary}
            type="button"
            disabled={busy || !runs}
            onClick={() => void run(() => settle(commands.runChatChecks(chat, null)))}
          >
            Run checks
          </button>
        ) : null}
      </div>
    </Modal>
  );
}
