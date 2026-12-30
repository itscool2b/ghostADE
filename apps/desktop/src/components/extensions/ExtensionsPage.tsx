import { useState } from "react";
import {
  commands,
  type Extension,
  type ExtensionFile,
  type ExtensionGiven,
  type ExtensionPreview,
  type ExtensionRights,
  type ExtensionRun,
  type ExtensionSource,
  type ProjectSummary,
} from "../../bindings";
import { pickFolder, settle } from "../../lib/ipc";
import { Modal } from "../chat/Modal";
import { RowMenu } from "../RowMenu";
import { Select } from "../Select";
import { Card, Fold, Notice, Row, Section, Switch } from "../settings/SettingsRow";
import type { ExtensionState } from "./useExtensions";
import "./extensions.css";

function command(words: string[]) {
  return words
    .map((word) => (/^[a-zA-Z0-9_.:/-]+$/.test(word) ? word : JSON.stringify(word)))
    .join(" ");
}
const primary = "g-button g-button-primary";
const outline = "g-button g-button-outline g-button-28";
const access: readonly [keyof ExtensionRights, string][] = [
  ["read", "Read chats, projects and usage"],
  ["chats", "Start, steer, queue and stop chats"],
  ["full", "Change chat settings, run projects and use the browser"],
  ["approve", "Answer permission requests"],
  ["full_access", "Start chats with full access"],
  ["ship", "Commit, push and open pull requests after review"],
  ["ship_unasked", "Publish without review"],
];
const trust =
  "An extension runs as you on this computer. These permissions limit only what it can do through Ghost. Install programs from people you trust.";
type Projects = readonly Pick<ProjectSummary, "id" | "name">[];
type Panel =
  | { view: "add" }
  | { view: "remove"; row: Extension }
  | { view: "log"; row: Extension; log: ExtensionRun[] }
  | {
      view: "review";
      file: ExtensionFile;
      source: ExtensionSource;
      missing: string[];
      preview?: ExtensionPreview;
      given?: ExtensionGiven;
    };
type Step = "review" | "rights" | "limits";

export function ExtensionsSwitch({
  state,
  open,
}: {
  readonly state: ExtensionState;
  readonly open: () => void;
}) {
  const { data, busy, act, error } = state;
  return (
    <Section title="Local programs">
      <Card>
        <Row title="Extensions" detail="Add commands and run programs when a chat finishes.">
          <Switch
            label="Extensions"
            checked={!!data?.on}
            disabled={!data || busy}
            onChange={(on) => void act(() => settle(commands.extensionsEnabled(on)))}
          />
        </Row>
        {data?.on ? (
          <Row title="Manage extensions" detail="Review programs, permissions and activity.">
            <button type="button" className={outline} onClick={open}>
              Open
            </button>
          </Row>
        ) : null}
      </Card>
      {error ? (
        <Notice tone="danger" role="alert">
          {error}
        </Notice>
      ) : null}
    </Section>
  );
}

export function ExtensionsPage({
  state,
  projects,
}: {
  readonly state: ExtensionState;
  readonly projects: Projects;
}) {
  const { data, error, busy, act, fail } = state;
  const [panel, view] = useState<Panel | null>(null);
  const [step, go] = useState<Step>("review");
  const [address, type] = useState("");
  const [given, give] = useState<ExtensionGiven>({});
  function close() {
    view(null);
    type("");
    fail("");
    go("review");
  }
  function review(row: Extension | ExtensionPreview) {
    const preview = "token" in row ? row : undefined;
    view({ view: "review", file: row.file, source: row.source, missing: row.missing, preview });
    const prior = row.given ?? {};
    const rights: ExtensionRights = {};
    for (const [key] of access) rights[key] = !!row.file.rights[key] && !!prior.rights?.[key];
    give({ ...prior, rights });
    go("review");
  }
  function save() {
    if (panel?.view !== "review") return;
    void act(async () => {
      if (panel.preview) await settle(commands.extensionAdd(panel.preview.token, given));
      else await settle(commands.extensionGive(panel.file.id, given));
      close();
    });
  }
  function inspect(source: "folder" | "github") {
    void act(async () => {
      const path = source === "folder" ? await pickFolder() : address.trim();
      if (path) review(await settle(commands.extensionLook(source, path)));
    });
  }
  const failure = error ? (
    <Notice role="alert" tone="danger">
      {error}
    </Notice>
  ) : null;
  const rows = data?.extensions ?? [];
  return (
    <>
      <Section
        title="Installed"
        action={
          <button
            type="button"
            className={primary}
            disabled={busy}
            onClick={() => {
              close();
              view({ view: "add" });
            }}
          >
            Add an extension
          </button>
        }
      >
        <Card>
          {!rows.length ? (
            <Row
              title="No extensions yet"
              detail="Choose a local folder or a GitHub repository. You can inspect the commands before installing."
            />
          ) : null}
          {rows.map((row) => (
            <Row
              key={row.file.id}
              title={row.file.name}
              detail={[
                row.stopped || row.file.description,
                row.running ? "Running" : row.on ? "On" : "Off",
                row.last_used_at
                  ? `Last used ${new Date(row.last_used_at).toLocaleString()}`
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            >
              <RowMenu
                label={`Options for ${row.file.name}`}
                disabled={busy}
                items={[
                  {
                    label: row.on ? "Turn off" : "Turn on",
                    onSelect: () =>
                      void act(() => settle(commands.extensionSetOn(row.file.id, !row.on))),
                  },
                  ...(row.running
                    ? [
                        {
                          label: "Stop",
                          onSelect: () =>
                            void act(() => settle(commands.extensionStop(row.file.id))),
                        },
                      ]
                    : []),
                  { label: "Permissions", onSelect: () => review(row) },
                  {
                    label: "Activity",
                    onSelect: () =>
                      void act(async () =>
                        view({
                          view: "log",
                          row,
                          log: await settle(commands.extensionRuns(row.file.id)),
                        }),
                      ),
                  },
                  {
                    label: "Review update",
                    onSelect: () =>
                      void act(async () =>
                        review(await settle(commands.extensionLookAgain(row.file.id))),
                      ),
                  },
                  { label: "Remove", danger: true, onSelect: () => view({ view: "remove", row }) },
                ]}
              />
            </Row>
          ))}
        </Card>
        {panel ? null : failure}
      </Section>
      <Fold summary="How extensions run">
        <p>{trust}</p>
      </Fold>
      {panel ? (
        <Modal
          title={
            panel.view === "add"
              ? "Add an extension"
              : panel.view === "remove"
                ? `Remove ${panel.row.file.name}?`
                : panel.view === "log"
                  ? `${panel.row.file.name} activity`
                  : panel.file.name
          }
          onClose={close}
          closeDisabled={busy}
        >
          <div className="remote-form">
            {panel.view === "add" ? (
              <>
                <Card>
                  <Row
                    title="Folder on this computer"
                    detail="Choose a folder containing ghost-extension.json."
                  >
                    <button
                      type="button"
                      className={outline}
                      disabled={busy}
                      onClick={() => inspect("folder")}
                    >
                      Choose folder
                    </button>
                  </Row>
                </Card>
                <label className="settings-field">
                  GitHub repository
                  <input
                    className="g-input"
                    value={address}
                    placeholder="https://github.com/owner/repository"
                    onChange={(event) => type(event.currentTarget.value)}
                  />
                </label>
                <button
                  type="button"
                  className={primary}
                  disabled={!address.trim() || busy}
                  onClick={() => inspect("github")}
                >
                  {busy ? "Reading…" : "Review"}
                </button>
              </>
            ) : null}
            {panel.view === "remove" ? (
              <>
                <p>
                  Stop its programs and remove its link and saved copy from this profile. The source
                  folder stays on disk.
                </p>
                <button
                  type="button"
                  className={primary}
                  disabled={busy}
                  onClick={() =>
                    void act(async () => {
                      await settle(commands.extensionRemove(panel.row.file.id));
                      close();
                    })
                  }
                >
                  Remove
                </button>
              </>
            ) : null}
            {panel.view === "log" ? (
              panel.log.length ? (
                panel.log.map((run) => (
                  <Fold
                    key={run.id}
                    summary={[
                      run.command ?? run.event?.replaceAll("_", " "),
                      run.outcome.replaceAll("_", " "),
                      new Date(run.started_at).toLocaleString(),
                    ].join(" · ")}
                  >
                    <div className="extension-card-text">
                      {[run.output, run.errors].filter(Boolean).join("\n") || "No output"}
                    </div>
                  </Fold>
                ))
              ) : (
                <Notice>No activity yet.</Notice>
              )
            ) : null}
            {panel.view === "review" ? (
              <>
                {step === "review" ? (
                  <>
                    <Card>
                      <Row
                        title={`${panel.file.version} · ${panel.file.author}`}
                        detail={panel.file.description}
                      />
                      <Row
                        title={panel.source.kind === "folder" ? "Folder" : "Repository"}
                        detail={[panel.source.address, panel.source.commit]
                          .filter(Boolean)
                          .join(" · ")}
                      />
                      {panel.file.commands.map((cmd) => (
                        <Row
                          key={cmd.id}
                          title={cmd.title}
                          detail={`${cmd.places.join(", ")} · ${command(cmd.run)}`}
                        />
                      ))}
                      {panel.file.events.map((event) => (
                        <Row
                          key={JSON.stringify(event)}
                          title={
                            event.on.replaceAll("_", " ") +
                            (event.every_minutes ? ` every ${event.every_minutes} minutes` : "")
                          }
                          detail={command(event.run)}
                        />
                      ))}
                    </Card>
                    {panel.missing.length ? (
                      <Notice tone="warning">Missing programs · {panel.missing.join(", ")}</Notice>
                    ) : null}
                    {panel.preview?.change ? (
                      <Fold summary="Files changed in this update">
                        {[
                          ...panel.preview.change.added,
                          ...panel.preview.change.changed,
                          ...panel.preview.change.removed,
                        ].map((path) => (
                          <p key={path}>{path}</p>
                        ))}
                      </Fold>
                    ) : null}
                    <Notice tone="warning">{trust}</Notice>
                    <button type="button" className={primary} onClick={() => go("rights")}>
                      Review permissions
                    </button>
                  </>
                ) : null}
                {step === "rights" ? (
                  <>
                    <Card>
                      {access
                        .filter(([key]) => !!panel.file.rights[key])
                        .map(([key, title]) => {
                          const rights = given.rights ?? {};
                          const needs: Partial<
                            Record<keyof ExtensionRights, keyof ExtensionRights>
                          > = {
                            chats: "read",
                            full: "chats",
                            approve: "chats",
                            full_access: "full",
                            ship: "chats",
                            ship_unasked: "ship",
                          };
                          const need = needs[key];
                          return (
                            <Row key={key} title={title}>
                              <Switch
                                label={title}
                                checked={!!rights[key]}
                                disabled={
                                  (!!need && !rights[need]) ||
                                  (key === "full_access" && !rights.approve)
                                }
                                onChange={(on) => {
                                  const next = { ...rights, [key]: on };
                                  for (const [name] of access) {
                                    const parent = needs[name];
                                    if (parent && !next[parent]) next[name] = false;
                                  }
                                  if (!next.approve) next.full_access = false;
                                  give({ ...given, rights: next });
                                }}
                              />
                            </Row>
                          );
                        })}
                      {!access.some(([key]) => panel.file.rights[key]) ? (
                        <Row title="No Ghost permissions requested" />
                      ) : null}
                    </Card>
                    <Notice>{trust}</Notice>
                  </>
                ) : null}
                {step === "limits" ? (
                  <Card>
                    <Row title="All projects" detail="Includes projects you add later.">
                      <Switch
                        disabled={busy}
                        label="All projects"
                        checked={given.projects == null}
                        onChange={(on) => give({ ...given, projects: on ? null : [] })}
                      />
                    </Row>
                    {given.projects
                      ? projects.map((p) => (
                          <Row key={p.id} title={p.name}>
                            <Switch
                              disabled={busy}
                              label={p.name}
                              checked={given.projects?.includes(p.id) ?? false}
                              onChange={(on) =>
                                give({
                                  ...given,
                                  projects: on
                                    ? [...(given.projects ?? []), p.id]
                                    : given.projects?.filter((id) => id !== p.id),
                                })
                              }
                            />
                          </Row>
                        ))
                      : null}
                    {given.rights?.chats ? (
                      <Row title="Daily starts" detail="Each new chat or message counts once.">
                        <Select
                          className="g-select"
                          aria-label="Daily starts"
                          value={String(given.day_limit ?? "")}
                          onChange={(e) =>
                            give({
                              ...given,
                              day_limit:
                                e.currentTarget.value === "" ? null : Number(e.currentTarget.value),
                            })
                          }
                        >
                          <option value="">Default</option>
                          {[5, 10, 25, 50, 100].map((n) => (
                            <option key={n} value={n}>
                              {n}
                            </option>
                          ))}
                          <option value="0">Unlimited</option>
                        </Select>
                      </Row>
                    ) : null}
                  </Card>
                ) : null}
                {step !== "review" ? (
                  <div className="g-dialog-actions">
                    <button
                      className={outline}
                      disabled={busy}
                      type="button"
                      onClick={() => go(step === "limits" ? "rights" : "review")}
                    >
                      Back
                    </button>
                    {step === "rights" && given.rights?.read ? (
                      <button type="button" className={primary} onClick={() => go("limits")}>
                        Choose projects
                      </button>
                    ) : (
                      <button type="button" className={primary} disabled={busy} onClick={save}>
                        {panel.preview
                          ? panel.preview.change
                            ? "Update and turn on"
                            : "Add and turn on"
                          : "Save"}
                      </button>
                    )}
                  </div>
                ) : null}
              </>
            ) : null}
            {failure}
          </div>
        </Modal>
      ) : null}
    </>
  );
}
