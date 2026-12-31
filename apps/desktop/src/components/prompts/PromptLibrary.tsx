import { useEffect, useRef, useState } from "react";
import type { SavedPrompt } from "../../bindings";
import { errorMessage } from "../../lib/errors";
import { inTauri } from "../../lib/ipc";
import {
  exportPrompt,
  promptAction,
  promptFile,
  suggestions,
  useSavedPrompts,
} from "../../lib/savedPrompts";
import { listedProjects, workspaceApi } from "../../lib/workspace";
import { RowMenu } from "../RowMenu";
import { Card, Row, Section } from "../settings/SettingsRow";
import { type Editing, PromptEditor } from "./PromptEditor";

export function PromptLibrary() {
  const { rows, error } = useSavedPrompts(null, true);
  const [editing, edit] = useState<Editing | null>(null);
  const [problem, report] = useState<string | null>(null);
  const [removed, remember] = useState<SavedPrompt | null>(null);
  const [names, setNames] = useState<Map<string, string>>(new Map());
  const file = useRef<HTMLInputElement>(null);
  const needsNames = rows.some((p) => p.project_id);
  useEffect(() => {
    if (!needsNames || !inTauri()) return;
    let live = true;
    void workspaceApi.snapshot().then(
      (snapshot) => {
        if (live) setNames(new Map(listedProjects(snapshot).map((p) => [p.id, p.name])));
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [needsNames]);
  const act = async (run: () => Promise<unknown>) => {
    report(null);
    try {
      await run();
    } catch (cause) {
      report(errorMessage(cause));
    }
  };
  const add = async (p: Pick<SavedPrompt, "name" | "text"> & Partial<SavedPrompt>) => {
    await promptAction({
      type: "save",
      id: null,
      name: p.name,
      text: p.text,
      choices: p.choices ?? {},
      agent_id: p.agent_id ?? null,
      project_id: p.project_id ?? null,
    });
    remember(null);
  };
  const load = async (picked: File) => {
    if (picked.size > 33792) throw new Error("Choose a Markdown file with up to 32 KB of text.");
    edit({ ...promptFile(await picked.text()), imported: true });
  };
  return (
    <Section
      title="Saved prompts"
      setting="Saved prompts"
      note={rows.length === 0 ? "Add a suggestion or save a message from a chat." : undefined}
      action={
        <RowMenu
          label="Add a saved prompt"
          items={[
            { label: "New prompt", onSelect: () => edit({ name: "", text: "" }) },
            { label: "Import Markdown", onSelect: () => file.current?.click() },
          ]}
        />
      }
    >
      <input
        type="file"
        ref={file}
        hidden
        accept=".md,text/markdown"
        aria-label="Import Markdown"
        onChange={(event) => {
          const picked = event.target.files?.[0];
          event.target.value = "";
          if (picked) void act(() => load(picked));
        }}
      />
      <Card>
        {rows.length
          ? rows.map((p) => (
              <Row
                key={p.id}
                setting={`prompt:${p.id}`}
                title={p.name}
                detail={`${p.project_id ? (names.get(p.project_id) ?? "One project") : "All projects"} · ${p.text.split("\n", 1)[0]?.slice(0, 96)}`}
              >
                <RowMenu
                  label={`Options for ${p.name}`}
                  items={[
                    { label: "Edit", onSelect: () => edit({ ...p, original: p }) },
                    {
                      label: "Duplicate",
                      onSelect: () =>
                        edit({
                          ...p,
                          name: `${p.name.slice(0, 55)} copy`,
                          original: p,
                          duplicate: true,
                        }),
                    },
                    { label: "Export Markdown", onSelect: () => void act(() => exportPrompt(p)) },
                    {
                      label: "Delete",
                      danger: true,
                      onSelect: () =>
                        void act(async () => {
                          await promptAction({ type: "delete", id: p.id });
                          remember(p);
                        }),
                    },
                  ]}
                />
              </Row>
            ))
          : suggestions.map((s) => (
              <Row key={s.name} setting={`prompt:${s.name}`} title={s.name} detail={s.text}>
                <button
                  type="button"
                  className="g-button g-button-28"
                  aria-label={`Add ${s.name}`}
                  onClick={() => void act(() => add(s))}
                >
                  Add
                </button>
              </Row>
            ))}
      </Card>
      {removed ? (
        <p role="status" className="ui-muted">
          {removed.name} deleted.{" "}
          <button
            type="button"
            className="g-button g-button-ghost g-button-24"
            onClick={() => void act(() => add(removed))}
          >
            Undo
          </button>
        </p>
      ) : null}
      {problem || error ? (
        <p className="ui-error" role="alert">
          {problem ?? error}
        </p>
      ) : null}
      {editing ? (
        <PromptEditor
          draft={editing}
          close={() => edit(null)}
          scope={
            editing.original?.project_id
              ? {
                  project: editing.original.project_id,
                  projectName: names.get(editing.original.project_id) ?? null,
                  agent: null,
                  choices: {},
                }
              : undefined
          }
        />
      ) : null}
    </Section>
  );
}
