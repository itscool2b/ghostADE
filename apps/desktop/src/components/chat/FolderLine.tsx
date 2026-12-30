import { FolderPlus, X } from "lucide-react";
import { useEffect, useState } from "react";
import type { ProjectFolder, RepoFolders } from "../../bindings";
import { errorMessage } from "../../lib/errors";
import { pickFolder } from "../../lib/ipc";
import { repoApi, selectedRepos } from "../../lib/repos";
import type { WorkspaceStore } from "../../lib/workspace";
import { Popover } from "./Popover";
import "./folder-line.css";

export function toggleFolder(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((other) => other !== id) : [...ids, id];
}

function FolderChoices({
  folders,
  selected,
  change,
  disabled,
}: {
  readonly folders: readonly ProjectFolder[];
  readonly selected: readonly string[];
  readonly change: (ids: string[]) => void;
  readonly disabled: boolean;
}) {
  return (
    <fieldset className="git-commit-files">
      <legend className="sr-only">Additional project folders</legend>
      {folders.map((folder) => (
        <label
          className="git-commit-file"
          key={folder.id}
          title={folder.path ?? folder.unavailable_reason ?? undefined}
        >
          <input
            type="checkbox"
            checked={selected.includes(folder.id)}
            disabled={
              disabled || (!selected.includes(folder.id) && (!folder.path || selected.length >= 32))
            }
            onChange={() => change(toggleFolder(selected, folder.id))}
          />
          <span>{folder.display_name}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function FolderLine({
  project,
  primary,
  folders,
  selected,
  change,
  workspace,
  agentName,
  disabled,
}: {
  readonly project: string;
  readonly primary: string;
  readonly folders: readonly ProjectFolder[];
  readonly selected: readonly string[];
  readonly change: (ids: string[]) => void;
  readonly workspace: WorkspaceStore;
  readonly agentName: string | null;
  readonly disabled: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const choices = folders.filter((item) => item.id !== primary && !item.worktree_of);
  async function choose() {
    setBusy(true);
    setError(null);
    try {
      const path = await pickFolder();
      if (!path) return;
      const result = await workspace.perform(() => workspace.api.addFolder(project, path));
      if (!result.ok) {
        setError(result.error);
        return;
      }
      const id = result.value.id;
      if (id === primary || selected.includes(id)) {
        setError("This folder is already in the chat.");
        return;
      }
      change([...selected, id]);
    } catch (reason) {
      setError(errorMessage(reason));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="folder-line">
      <Popover
        label="Additional folders"
        triggerLabel="Add a folder"
        className="folder-line-menu"
        trigger={
          <>
            <FolderPlus size={14} aria-hidden="true" /> Add a folder
          </>
        }
      >
        <FolderChoices
          folders={choices}
          selected={selected}
          change={change}
          disabled={busy || disabled}
        />
        <button
          type="button"
          className="g-menu-item"
          disabled={busy || disabled || selected.length >= 32}
          onClick={() => void choose()}
        >
          Add a folder to the project…
        </button>
        <p className="ui-muted">
          Adding a project folder makes it available to other chats in this project.
        </p>
        {error ? (
          <p role="alert" className="ui-error">
            {error}
          </p>
        ) : null}
      </Popover>
      {selected.map((id) => {
        const folder = choices.find((item) => item.id === id);
        return (
          <button
            type="button"
            key={id}
            disabled={busy || disabled}
            className="g-button g-button-ghost g-button-24"
            title={folder?.path ?? undefined}
            onClick={() => change(toggleFolder(selected, id))}
          >
            <span>{folder?.display_name ?? "Unavailable folder"}</span>
            <X size={12} aria-label="Remove" />
          </button>
        );
      })}
      {selected.length > 0 && agentName ? (
        <span className="ui-muted">{agentName} works in the first folder only.</span>
      ) : null}
    </div>
  );
}

export function ChatFolders({
  chatId,
  onChange,
}: {
  readonly chatId: string;
  readonly onChange: () => void;
}) {
  const [scope, setScope] = useState<RepoFolders | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void repoApi.read(chatId).then(
      (value) => {
        if (active) setScope(value);
      },
      () => {
        if (active) setScope(null);
      },
    );
    return () => {
      active = false;
    };
  }, [chatId]);
  if (!scope?.choices.length) return null;
  return (
    <>
      <h3>Folders on next start</h3>
      <FolderChoices
        folders={scope.choices}
        selected={scope.selected}
        disabled={busy}
        change={(ids) => {
          setBusy(true);
          setError(null);
          void repoApi
            .select(chatId, ids)
            .then(
              (value) => {
                setScope(value);
                onChange();
              },
              (failure) => setError(errorMessage(failure)),
            )
            .finally(() => setBusy(false));
        }}
      />
      <p className="ui-muted">
        Changes and undo for a turn cover the first folder. Use Git workspace to review other
        repositories separately.
      </p>
      {error ? (
        <p role="alert" className="ui-error">
          {error}
        </p>
      ) : null}
    </>
  );
}

export function RepoChanges({
  chatId,
  revision,
  status,
}: {
  readonly chatId: string;
  readonly revision: number;
  readonly status: string;
}) {
  const [rows, setRows] = useState<{ id: string; name: string; files: string[]; error?: string }[]>(
    [],
  );
  useEffect(() => {
    let active = true;
    void revision;
    void status;
    void repoApi.read(chatId).then(
      async (view) => {
        const result = await Promise.all(
          selectedRepos(view).map(async (folder) => {
            const row = { id: folder.id, name: folder.display_name };
            try {
              const workspace = await repoApi.inspect(chatId, folder.id);
              return { ...row, files: workspace.files.map((file) => file.path) };
            } catch (reason) {
              return { ...row, files: [], error: errorMessage(reason) };
            }
          }),
        );
        if (active) setRows(result);
      },
      () => {
        if (active) setRows([]);
      },
    );
    return () => {
      active = false;
    };
  }, [chatId, status, revision]);
  return rows.length ? (
    <div className="repo-changes">
      <details>
        <summary>
          Other repositories · {rows.reduce((sum, row) => sum + row.files.length, 0)} changed paths
        </summary>
        <p>Working copies in Git. Undo and the turn selector cover the first folder only.</p>
        {rows.map((row) => (
          <section key={row.id}>
            <strong>{row.name}</strong>
            {row.error ? (
              <p>{row.error}</p>
            ) : row.files.length ? (
              <ul>
                {row.files.map((path) => (
                  <li key={path}>
                    <code>{path}</code>
                  </li>
                ))}
              </ul>
            ) : (
              <p>No pending changes.</p>
            )}
          </section>
        ))}
      </details>
    </div>
  ) : null;
}
