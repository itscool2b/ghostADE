import {
  type FormEvent,
  type KeyboardEvent,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { RuleChange, RuleProposal } from "../../bindings";
import { RULE_CHARS, saidHowOften, WIDENS } from "../../lib/chatRules";
import { composing } from "../../lib/composing";
import { fitTextarea } from "../../lib/fitTextarea";
import { ago } from "../../lib/plugins/format";
import { Select } from "../Select";
import { State } from "./SettingsRow";

/** A rule's messages shown before "Show all". */
const FIRST = 5;

interface RuleProps {
  /** What the folder a rule goes into is called; null is everywhere. */
  readonly placeName: (folder: string | null) => string;
  /** The rule that came back with Undo: the keyboard goes on from there. */
  readonly back: string | null;
  /** The rule whose last change was refused, and why. */
  readonly wrong: { readonly id: string; readonly why: string } | null;
  /** Keeps a change. Its refusal, as a sentence. */
  readonly onChange: (id: string, change: RuleChange) => Promise<string | null>;
  readonly onRefuse: (rule: RuleProposal) => void;
}

/** One proposed rule, or those that contradict each other, under one line that says so. */
export function Rules({
  rules,
  ...props
}: RuleProps & { readonly rules: readonly RuleProposal[] }) {
  const line = useId();
  const each = rules.map((rule) => <Rule key={rule.id} rule={rule} {...props} />);
  if (rules.length === 1) return each;
  return (
    // biome-ignore lint/a11y/useSemanticElements: Rules in a list, not the fields of a form.
    <div role="group" aria-labelledby={line}>
      <p className="rules-opposed" id={line}>
        <State tone="amber">These contradict each other. Choosing one leaves the other out.</State>
      </p>
      {each}
    </div>
  );
}

/** What was just said No to, in its place, for as long as that can be taken back. */
export function Refused({ rule, onUndo }: { readonly rule: string; readonly onUndo: () => void }) {
  const undo = useRef<HTMLButtonElement>(null);
  // It stands where No was pressed, and so does the keyboard.
  useLayoutEffect(() => undo.current?.focus({ preventScroll: true }), []);
  return (
    <div className="g-card-row settings-row rules-refused">
      <p role="status">Not proposed again: “{rule}”</p>
      <button
        type="button"
        ref={undo}
        className="g-button g-button-ghost g-button-28"
        onClick={onUndo}
      >
        Undo
      </button>
    </div>
  );
}

function Rule({
  rule,
  placeName,
  back,
  wrong,
  onChange,
  onRefuse,
}: RuleProps & { readonly rule: RuleProposal }) {
  const [editing, setEditing] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const edit = useRef<HTMLButtonElement>(null);
  const { id, widens, against } = rule;
  useLayoutEffect(() => {
    if (back === id) box.current?.focus({ preventScroll: true });
  }, [back, id]);
  // The button is there again once the form has gone, and the keyboard with it.
  const was = useRef(false);
  useLayoutEffect(() => {
    if (was.current && !editing) edit.current?.focus({ preventScroll: true });
    was.current = editing;
  }, [editing]);
  if (editing)
    return (
      <div className="g-card-row settings-row rules-rule">
        <EditRule
          rule={rule}
          placeName={placeName}
          onSave={onChange}
          onClose={() => setEditing(false)}
        />
      </div>
    );
  return (
    <div className="g-card-row settings-row rules-rule">
      <label className="settings-check">
        <input
          type="checkbox"
          ref={box}
          checked={rule.chosen}
          onChange={(event) =>
            void onChange(id, { type: "chosen", chosen: event.currentTarget.checked })
          }
        />
        <span>{rule.rule}</span>
      </label>
      <div className="g-card-aside">
        <button
          type="button"
          ref={edit}
          className="g-button g-button-ghost g-button-28"
          aria-label={`Change “${rule.rule}”`}
          onClick={() => setEditing(true)}
        >
          Change
        </button>
        <button
          type="button"
          className="g-button g-button-ghost g-button-28"
          aria-label={`No to “${rule.rule}”`}
          onClick={() => onRefuse(rule)}
        >
          No
        </button>
      </div>
      {widens || against ? (
        <div className="g-card-span rules-warns">
          {widens ? <State tone="amber">{WIDENS[widens]}</State> : null}
          {against ? (
            <State tone="amber">Your instructions say the opposite: “{against}”</State>
          ) : null}
        </div>
      ) : null}
      <Why rule={rule} place={placeName(rule.folder_id)} />
      {wrong?.id === id ? (
        <p className="g-card-span rules-wrong ui-error" role="alert">
          {wrong.why}
        </p>
      ) : null}
    </div>
  );
}

/** Why a rule is proposed, with the messages it comes from under it, and where it would go. */
function Why({ rule, place }: { readonly rule: RuleProposal; readonly place: string }) {
  const [all, setAll] = useState(false);
  const { messages } = rule;
  const shown = all ? messages : messages.slice(0, FIRST);
  return (
    <div className="g-card-span rules-why">
      <details className="g-fold">
        <summary>{saidHowOften(rule)}</summary>
        <ul className="rules-messages">
          {shown.map((message) => (
            <li key={`${message.chat_id}:${message.at}:${message.text}`}>
              <p>{message.text}</p>
              <span>
                {[message.project, message.chat || "New chat", ago(message.at)]
                  .filter(Boolean)
                  .join(" · ")}
              </span>
            </li>
          ))}
        </ul>
        {messages.length > shown.length ? (
          <button
            type="button"
            className="g-button g-button-ghost g-button-28 rules-all"
            onClick={() => setAll(true)}
          >
            Show all {messages.length}
          </button>
        ) : null}
      </details>
      <span className="rules-place">{place}</span>
    </div>
  );
}

/**
 * The words of a rule and where it goes, changed in its place. Enter saves and Escape leaves it. It
 * stays open until the change is kept, with what is wrong under the words.
 */
function EditRule({
  rule,
  placeName,
  onSave,
  onClose,
}: Pick<RuleProps, "placeName"> & {
  readonly rule: RuleProposal;
  readonly onSave: RuleProps["onChange"];
  readonly onClose: () => void;
}) {
  const [words, setWords] = useState(rule.rule);
  const [folder, setFolder] = useState(rule.folder_id);
  const [saving, setSaving] = useState(false);
  const [why, setWhy] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const [goes, wrong] = [useId(), useId()];
  useLayoutEffect(() => {
    void words;
    if (field.current) fitTextarea(field.current, 36, 240);
  }, [words]);
  useLayoutEffect(() => {
    const node = field.current;
    node?.focus({ preventScroll: true });
    node?.setSelectionRange(node.value.length, node.value.length);
    node?.form?.scrollIntoView({ block: "nearest" });
  }, []);
  const save = async (event?: FormEvent) => {
    event?.preventDefault();
    if (saving) return;
    setWhy(null);
    setSaving(true);
    const changes: RuleChange[] = [];
    if (words.trim() !== rule.rule) changes.push({ type: "words", rule: words });
    if (folder !== rule.folder_id) changes.push({ type: "place", folder_id: folder });
    for (const change of changes) {
      const refused = await onSave(rule.id, change);
      if (!refused) continue;
      setSaving(false);
      return setWhy(refused);
    }
    onClose();
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || composing(event.nativeEvent)) return;
    // Settings behind it stays open.
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };
  // Where its messages are from, and where it goes now.
  const places = new Set([...rule.folders, ...(rule.folder_id === null ? [] : [rule.folder_id])]);
  return (
    <form
      className="g-card-span rules-edit"
      aria-label="Change the rule"
      onSubmit={(event) => void save(event)}
      onKeyDown={onKeyDown}
    >
      <textarea
        ref={field}
        className="g-textarea"
        aria-label="The rule"
        aria-invalid={why !== null}
        aria-describedby={why !== null ? wrong : undefined}
        maxLength={RULE_CHARS}
        value={words}
        readOnly={saving}
        onChange={(event) => setWords(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || composing(event.nativeEvent)) return;
          // One sentence: there is no second line to begin.
          event.preventDefault();
          if (!event.repeat) void save();
        }}
      />
      {why !== null ? (
        <p className="ui-error" id={wrong} role="alert">
          {why}
        </p>
      ) : null}
      <div className="rules-edit-foot">
        <span id={goes}>Goes into</span>
        <Select
          className="g-select settings-select"
          aria-labelledby={goes}
          value={folder ?? ""}
          onChange={(event) => setFolder(event.currentTarget.value || null)}
        >
          <option value="">{placeName(null)}</option>
          {[...places].map((id) => (
            <option key={id} value={id}>
              {placeName(id)}
            </option>
          ))}
        </Select>
        <div className="settings-actions">
          <button type="button" className="g-button g-button-ghost g-button-28" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="g-button g-button-28">
            Save
          </button>
        </div>
      </div>
    </form>
  );
}
