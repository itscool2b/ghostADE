import {
  Fragment,
  type KeyboardEvent,
  type RefObject,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { flushSync } from "react-dom";
import type { SavedPrompt, SlashCommand } from "../../bindings";
import { matchingCommands, slashQuery } from "../../lib/chat/present";
import { composing } from "../../lib/composing";
import { errorMessage } from "../../lib/errors";
import {
  fillPrompt,
  type PromptScope,
  promptAction,
  useSavedPrompts,
} from "../../lib/savedPrompts";
import type { PaletteCommand } from "../chat/CommandPalette";
import { Modal } from "../chat/Modal";
import { SlashMenu } from "../chat/SlashMenu";
import { Card, Row } from "../settings/SettingsRow";
import { type Editing, PromptEditor } from "./PromptEditor";

type Options = {
  input: RefObject<HTMLTextAreaElement | null>;
  scope?: PromptScope;
  text: string;
  setText: (text: string) => void;
  disabled?: boolean;
  commands?: readonly SlashCommand[];
  closeAgentMenu?: () => void;
  saveSent?: boolean;
};
export type PromptActions = { open: () => void; save: (() => void) | null };

type Target = { commands: PaletteCommand[]; save: (text: string) => void };
const targets = new Map<HTMLTextAreaElement, Target>();
function activeTarget() {
  for (const [field, target] of targets) {
    if (field.getClientRects().length && !field.closest("[inert],[hidden]")) return target;
  }
}
export function promptPalette(): PaletteCommand[] {
  return activeTarget()?.commands ?? [];
}
export function saveSentPrompt(text: string) {
  activeTarget()?.save(text);
}

/** The message box remains a native textarea. Browser editing, paste, undo and IME still work.
 * Keep the open chat's slash commands and the person's prompts in one keyboard list. */
export function usePromptBox({
  input,
  scope,
  text,
  setText,
  disabled,
  commands = [],
  closeAgentMenu,
}: Options) {
  const { rows, error } = useSavedPrompts(scope?.project ?? null, false, !!scope);
  const [library, showLibrary] = useState(false);
  const [editing, edit] = useState<Editing | null>(null);
  const [chosen, choose] = useState<SavedPrompt | null>(null);
  const [offer, suggest] = useState<SavedPrompt | null>(null);
  const [problem, report] = useState<string | null>(null);
  const [warned, warn] = useState<string | null>(null);
  const [active, highlight] = useState(0);
  const [closed, closeMenu] = useState<string | null>(null);
  const mirror = useRef<HTMLDivElement>(null);
  const id = useId();
  const filled = chosen ? fillPrompt(text) : null;
  const blanks = filled?.blanks ?? [];
  const status =
    warned === text && blanks.length
      ? `Still blank: ${filled?.missing.join(", ")}. Press Enter again to send without these words.`
      : null;

  useEffect(() => {
    if (!text) {
      choose(null);
      suggest(null);
      report(null);
      warn(null);
    }
    if (closed !== null && closed !== text) closeMenu(null);
    if (warned !== null && warned !== text) warn(null);
  }, [text, closed, warned]);

  const apply = async (prompt: SavedPrompt) => {
    if (!scope?.apply || !prompt.agent_id) return;
    try {
      report(await scope.apply(prompt.agent_id, prompt.choices));
    } catch (cause) {
      report(errorMessage(cause));
    }
  };
  const insert = (prompt: SavedPrompt) => {
    showLibrary(false);
    requestAnimationFrame(() => {
      const field = input.current;
      if (!field || field.disabled || field.readOnly) return;
      if (prompt.project_id && prompt.project_id !== scope?.project) return;
      const replace = slashQuery(field.value) !== null;
      field.focus();
      if (replace) field.select();
      const at = field.selectionStart;
      const before = field.value;
      const result = before.slice(0, at) + prompt.text + before.slice(field.selectionEnd);
      // insertText adds one undo step. Not all webviews implement it.
      document.execCommand?.("insertText", false, prompt.text);
      flushSync(() => {
        setText(result);
        choose(prompt);
        closeMenu(result);
        suggest(null);
        report(null);
        warn(null);
        highlight(0);
        closeAgentMenu?.();
      });
      const first = fillPrompt(prompt.text).blanks[0];
      if (first) field.setSelectionRange(at + first.start, at + first.end);
      else field.setSelectionRange(at + prompt.text.length, at + prompt.text.length);
      if (scope?.fresh) void apply(prompt);
      else if (
        prompt.agent_id &&
        (scope?.agent !== prompt.agent_id ||
          Object.keys(prompt.choices.options ?? {}).some(
            (key) =>
              JSON.stringify(prompt.choices.options?.[key]) !==
              JSON.stringify(scope?.choices.options?.[key]),
          ) ||
          (prompt.choices.access && prompt.choices.access !== scope?.choices.access))
      )
        suggest(prompt);
      void promptAction({ type: "used", id: prompt.id, project_id: scope?.project ?? null }).catch(
        () => {},
      );
    });
  };
  useLayoutEffect(() => {
    const field = input.current;
    if (!scope || !field || disabled) return;
    targets.set(field, {
      commands: rows.map((p) => ({
        id: `saved-${p.id}`,
        title: `Saved prompt: ${p.name}`,
        detail: "Insert in this message",
        searchOnly: true,
        run: () => insert(p),
      })),
      save: (message) => edit({ name: "", text: message }),
    });
    return () => {
      targets.delete(field);
    };
  });
  useLayoutEffect(() => {
    const field = input.current;
    const view = mirror.current;
    if (!field || !view) return;
    const sync = () => {
      view.scrollTop = field.scrollTop;
    };
    sync();
    field.addEventListener("scroll", sync);
    return () => field.removeEventListener("scroll", sync);
  });
  const query = disabled || closed === text ? null : slashQuery(text);
  const custom = rows.map((p) => ({
    name: p.name.replace(/\s+/g, "-"),
    description: "Saved prompt",
    input_hint: null,
    prompt: p,
  }));
  const matches = query === null ? [] : matchingCommands([...commands, ...custom], query);
  const select = (command: SlashCommand) => {
    const saved = custom.find((row) => row === command);
    if (saved) insert(saved.prompt);
    else {
      setText(`/${command.name} `);
      highlight(0);
    }
  };
  const keys = (event: KeyboardEvent<HTMLTextAreaElement>): boolean => {
    if (disabled || composing(event.nativeEvent)) return false;
    const key = event.key;
    if (matches.length) {
      if (key === "ArrowDown" || key === "ArrowUp") {
        highlight(
          (value) => (value + (key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length,
        );
      } else if (key === "Enter" || key === "Tab") {
        const command = matches[Math.min(active, matches.length - 1)];
        if (command) select(command);
      } else if (key === "Escape") {
        closeMenu(text);
        closeAgentMenu?.();
      } else {
        highlight(0);
        return false;
      }
      event.preventDefault();
      return true;
    }
    if (key !== "Tab" || !blanks.length || event.ctrlKey || event.altKey || event.metaKey)
      return false;
    const field = event.currentTarget;
    const next = event.shiftKey
      ? blanks.findLast((b) => b.end <= field.selectionStart)
      : blanks.find((b) => b.start >= field.selectionEnd);
    if (!next) return false;
    event.preventDefault();
    field.setSelectionRange(next.start, next.end);
    return true;
  };
  const prepare = (): string | null => {
    if (!filled) return text;
    if (blanks.length && warned !== text) {
      warn(text);
      const first = blanks[0];
      input.current?.focus();
      if (first) input.current?.setSelectionRange(first.start, first.end);
      return null;
    }
    if (filled.filled !== text) setText(filled.filled);
    return filled.filled;
  };
  const actions: PromptActions | undefined =
    scope && !disabled
      ? {
          open: () => showLibrary(true),
          save: text.trim() ? () => edit({ text, name: "" }) : null,
        }
      : undefined;
  const overlay =
    blanks.length && !disabled ? (
      <div ref={mirror} className="dictation-ghost prompt-ghost" aria-hidden="true">
        {blanks.map((b, index) => (
          <Fragment key={b.start}>
            {text.slice(blanks[index - 1]?.end ?? 0, b.start)}
            <mark>{text.slice(b.start, b.end)}</mark>
          </Fragment>
        ))}
        {text.slice(blanks.at(-1)?.end)}
      </div>
    ) : null;
  const view = (
    <>
      {matches.length ? (
        <SlashMenu
          id={id}
          commands={matches}
          active={Math.min(active, matches.length - 1)}
          onChoose={select}
        />
      ) : null}
      {status || problem || offer || blanks.length ? (
        <div className="prompt-hint" role="status">
          {status ??
            problem ??
            (offer ? `Saved for ${offer.agent_id}. ` : "Tab moves between blanks.")}
          {offer && !status && !problem ? (
            <button
              type="button"
              className="g-button g-button-ghost g-button-24"
              onClick={() => {
                suggest(null);
                void apply(offer);
              }}
            >
              Use settings
            </button>
          ) : null}
        </div>
      ) : null}
      {library ? (
        <Modal title="Saved prompts" onClose={() => showLibrary(false)}>
          {error ? (
            <p role="alert" className="ui-error">
              {error}
            </p>
          ) : null}
          {!rows.length ? (
            <p className="ui-muted">
              Write a message and choose Save as a prompt in the plus menu. Add examples in Settings
              under Chats.
            </p>
          ) : (
            <Card>
              {rows.map((p) => (
                <Row key={p.id} title={p.name} detail={p.text.split("\n", 1)[0]?.slice(0, 100)}>
                  <button
                    type="button"
                    className="g-button g-button-28"
                    aria-label={`Insert ${p.name}`}
                    onClick={() => insert(p)}
                  >
                    Insert
                  </button>
                </Row>
              ))}
            </Card>
          )}
        </Modal>
      ) : null}
      {editing ? <PromptEditor draft={editing} scope={scope} close={() => edit(null)} /> : null}
    </>
  );
  return { actions, overlay, view, keys, prepare, menu: matches.length ? id : undefined };
}
