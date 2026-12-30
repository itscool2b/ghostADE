import { type ReactNode, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type {
  InstructionsAddedRule,
  InstructionsTarget,
  RuleChange,
  RuleProposal,
  RulesAgent,
  RulesChoice,
  RulesView,
} from "../../bindings";
import {
  additions,
  cameTo,
  chosenReader,
  counted,
  fromElsewhere,
  goingOn,
  grouped,
  MOST_OPEN,
  type RulesApi,
  readers,
  withAdded,
  withChange,
} from "../../lib/chatRules";
import { errorMessage } from "../../lib/errors";
import { bringIntoView, useClock, useLasting } from "../../lib/hooks";
import {
  GLOBAL,
  type InstructionsApi,
  listNames,
  parseTargetKey,
  targetKey,
} from "../../lib/instructions";
import { Modal } from "../chat/Modal";
import { MakeRoom } from "../MakeRoom";
import { Select } from "../Select";
import { useWhole } from "../whole";
import type { InstructionsFolder } from "./InstructionsPanel";
import { ReviewDialog } from "./InstructionsReview";
import { Refused, Rules } from "./RuleProposals";
import { Card, Fold, Notice, Row, Section } from "./SettingsRow";
import "./rules-from-chats.css";

/** Settings' search finds the section and its first row by these (settingsIndex.ts). */
const TITLE = "Rules from your chats";
const READER = "Agent that reads your messages";
/** "5 minutes ago" is read again this often. */
const MINUTE = 60_000;

/** One of the places "Add 3 rules" writes to: each is reviewed by itself. */
interface Place {
  readonly name: string;
  readonly target: InstructionsTarget;
  readonly rules: InstructionsAddedRule[];
}

/**
 * What the section shows: Rust's last answer, and ahead of it what the person just pressed. Saving
 * goes on behind that, one after the other. Once the last is done the section is read again, so
 * what was refused goes back to how it is.
 */
function useRules(api: RulesApi, target: InstructionsTarget) {
  const key = targetKey(target);
  const [shown, setShown] = useState<{ readonly key: string; readonly view: RulesView } | null>(
    null,
  );
  const [error, setError] = useState<string | null>(null);
  const asked = useRef(0);
  const saving = useRef(0);
  const queue = useRef<Promise<unknown>>(Promise.resolve());
  const read = useCallback(async () => {
    const mine = ++asked.current;
    try {
      const view = await api.view(parseTargetKey(key));
      // Read again since, or it may be from before what is being saved.
      if (mine !== asked.current || saving.current > 0) return;
      setShown({ key, view });
      setError(null);
    } catch (failure) {
      if (mine === asked.current) setError(errorMessage(failure));
    }
  }, [api, key]);
  useEffect(() => {
    const again = () => void read();
    const back = () => {
      if (document.visibilityState === "visible") again();
    };
    again();
    const stop = api.subscribe(again);
    // A chat may have been deleted meanwhile, and what was quoted from it goes with it.
    window.addEventListener("focus", back);
    return () => {
      stop();
      window.removeEventListener("focus", back);
    };
  }, [api, read]);
  /** Shows `ahead` at once and keeps it by `send`. Answers why it was refused, as a sentence. */
  const save = useCallback(
    async (ahead: (view: RulesView) => RulesView, send: () => Promise<void>) => {
      setShown((current) => current && { ...current, view: ahead(current.view) });
      saving.current += 1;
      const sent = queue.current.then(send);
      queue.current = sent.catch(() => {});
      let why: string | null = null;
      try {
        await sent;
      } catch (failure) {
        why = errorMessage(failure);
      }
      saving.current -= 1;
      if (saving.current === 0) await read();
      return why;
    },
    [read],
  );
  return { view: shown?.view ?? null, of: shown?.key ?? key, error, read, save };
}

/**
 * "Rules from your chats" (docs/instructions.md): what the person keeps telling agents, proposed as
 * lines for the files of this page. Messages are read and sent only when they press Look for rules,
 * the page says before that what is read and who gets it, and a rule is written by the page's own
 * review and by nothing else. What comes back is text by a machine that read other text: it is
 * shown as text, and nothing of it is chosen that lets agents do more.
 */
export function RulesFromChats({
  api,
  target,
  folders,
  held,
  onAdded,
  onAgents,
}: {
  readonly api: InstructionsApi;
  /** What the page is open on: every project's chats for the person's own files, else one's. */
  readonly target: InstructionsTarget;
  readonly folders: readonly InstructionsFolder[];
  /** The text above has changes nobody saved: a rule written under them would be lost in them. */
  readonly held: boolean;
  /** Files were written: the page reads them again. */
  readonly onAdded: () => void;
  readonly onAgents?: () => void;
}) {
  const { view, of, error: unread, read, save } = useRules(api.rules, target);
  useWhole(view !== null || unread !== null);
  /** From the press until the section was read again after it. */
  const [pressed, setPressed] = useState(false);
  /** The look that runs, or that just ended, began with a press here. */
  const [mine, setMine] = useState(false);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  /** What was said No to last, and where it stood. */
  const [gone, setGone] = useState<{ readonly rule: RuleProposal; readonly at: number } | null>(
    null,
  );
  const [back, setBack] = useState<string | null>(null);
  const [wrong, setWrong] = useState<{ readonly id: string; readonly why: string } | null>(null);
  const [adding, setAdding] = useState<{
    readonly places: readonly Place[];
    readonly at: number;
    readonly added: number;
  } | null>(null);
  const [forgetting, setForgetting] = useState(false);
  const press = useRef<HTMLButtonElement>(null);
  /** What was pressed goes with what it did. The keyboard goes on at the section's own button. */
  const [answered, setAnswered] = useState(0);
  useEffect(() => {
    if (answered > 0 && document.activeElement === document.body)
      press.current?.focus({ preventScroll: true });
  }, [answered]);
  const list = useRef<HTMLUListElement>(null);
  const now = useClock(view?.last != null, MINUTE);

  const proposals = view?.proposals ?? [];
  const chosen = proposals.filter((proposal) => proposal.chosen).length;
  const kept = proposals.length + (view?.refused ?? 0);
  const full = proposals.length >= MOST_OPEN;
  const reader = view && chosenReader(view);
  const looks = pressed || view?.looking != null;
  // One that is over within a moment, because nothing was new, is not announced first. One that ran
  // before the page was opened stands there from its first frame.
  const lasting = useLasting(looks);
  const running = looks && (lasting || !mine);
  const line = running
    ? goingOn(view?.looking?.asked ?? null)
    : view && (view.last ? cameTo(view.last, proposals.length, now) : fromElsewhere(view));

  const clear = () => {
    setTrouble(null);
    setDone(null);
    setGone(null);
    setWrong(null);
    setBack(null);
  };
  const look = async () => {
    if (looks) return;
    clear();
    setMine(true);
    setPressed(true);
    setTrouble(
      await save(
        (current) => ({ ...current, failed: null }),
        () => api.rules.look(target),
      ),
    );
    setPressed(false);
  };
  // After the press that begins it, in the same line: a Stop can never come before its look.
  const stop = async () => {
    setPressed(false);
    setMine(false);
    setTrouble(await save((current) => ({ ...current, looking: null }), api.rules.stop));
  };
  const why = unread ?? trouble ?? (running ? null : (view?.failed ?? null));
  // What it brings comes into view for whoever still stands where they pressed.
  const looked = useRef(false);
  useEffect(() => {
    const ended = looked.current && !looks;
    looked.current = looks;
    if (!ended || !mine) return;
    setMine(false);
    // In it, or around it: WebKit gives a pressed button no focus.
    const at = document.activeElement;
    const here = press.current?.closest("section");
    const stayed = !at || !here || here.contains(at) || at.contains(here);
    if (!stayed || why !== null) return;
    bringIntoView(list.current);
    // With that many the button is off, so the keyboard goes on at the first of them.
    if (full) list.current?.querySelector("input")?.focus({ preventScroll: true });
  }, [looks, mine, why, full]);

  const change = async (id: string, what: RuleChange) => {
    setWrong(null);
    setBack(null);
    setDone(null);
    const refusal = await save(
      (current) => withChange(current, id, what),
      () => api.rules.change(id, what),
    );
    if (refusal) setWrong({ id, why: refusal });
    return refusal;
  };
  const refuse = async (rule: RuleProposal) => {
    setGone({ rule, at: proposals.findIndex((proposal) => proposal.id === rule.id) });
    if (await change(rule.id, { type: "refused", refused: true })) setGone(null);
  };
  const takeBack = async () => {
    if (!gone) return;
    const { rule, at } = gone;
    setGone(null);
    setBack(rule.id);
    setTrouble(
      await save(
        (current) => ({
          ...current,
          refused: Math.max(0, current.refused - 1),
          proposals: [...current.proposals.slice(0, at), rule, ...current.proposals.slice(at)],
        }),
        () => api.rules.change(rule.id, { type: "refused", refused: false }),
      ),
    );
  };
  const choose = async (choice: RulesChoice) => {
    setTrouble(
      await save(
        (current) => ({ ...current, choice }),
        () => api.rules.choose(choice),
      ),
    );
  };
  const forget = async () => {
    setForgetting(false);
    setAnswered((times) => times + 1);
    clear();
    setMine(false);
    setTrouble(
      await save(
        (current) => ({
          ...current,
          looking: null,
          failed: null,
          last: null,
          since: null,
          proposals: [],
          refused: 0,
        }),
        api.rules.forget,
      ),
    );
  };

  const placeName = (folder: string | null) =>
    folder === null
      ? "Everywhere"
      : (folders.find((known) => known.id === folder)?.label ?? "Another project");
  const places = additions(proposals).map(({ folder_id, rules }) => ({
    name: placeName(folder_id),
    target: folder_id === null ? GLOBAL : ({ type: "folder", folder_id } as const),
    rules,
  }));
  const blocked = held && places.some((place) => targetKey(place.target) === of);
  const add = () => {
    clear();
    setAdding({ places, at: 0, added: 0 });
  };
  const endAdding = (added: number) => {
    setAdding(null);
    setAnswered((times) => times + 1);
    if (added > 0)
      setDone(`Added ${counted(added, "rule")}. New chats read ${added === 1 ? "it" : "them"}.`);
  };
  const place = adding?.places[adding.at];

  // The rules in their order, those that contradict each other in one part, and what was just said
  // No to where it stood.
  const parts: { readonly key: string; readonly content: ReactNode }[] = [];
  const refused = gone && {
    key: `no:${gone.rule.id}`,
    content: <Refused rule={gone.rule.rule} onUndo={() => void takeBack()} />,
  };
  let before = 0;
  for (const group of grouped(proposals)) {
    if (refused && before === gone.at) parts.push(refused);
    before += group.length;
    parts.push({
      key: group.map((rule) => rule.id).join("+"),
      content: (
        <Rules
          rules={group}
          placeName={placeName}
          back={back}
          wrong={wrong}
          onChange={change}
          onRefuse={(rule) => void refuse(rule)}
        />
      ),
    });
  }
  if (refused && !parts.includes(refused)) parts.push(refused);

  return (
    <>
      <Section
        title={TITLE}
        setting={TITLE}
        // Another scope's chats were asked for, and until they are here this is about the last one's.
        inert={of !== targetKey(target)}
        note={`Ghost reads what you wrote${of === "global" ? "" : " in this project"} in the last 30 days and asks an agent what you keep repeating. Nothing is read or sent until you press.`}
        action={
          view && !reader && !running ? null : (
            <button
              type="button"
              ref={press}
              className="g-button g-button-outline g-button-28"
              disabled={!running && (view === null || full)}
              // Enter that is still held down from the palette is no press of this button.
              onKeyDown={(event) => {
                if (event.repeat && event.key === "Enter") event.preventDefault();
              }}
              // The second half of a double click would stop what the first half began.
              onClick={(event) => {
                if (event.detail < 2) void (running ? stop() : look());
              }}
            >
              {running ? "Stop" : view?.since != null ? "Look again" : "Look for rules"}
            </button>
          )
        }
      >
        <Card className="rules-looks">
          {view && !reader ? (
            <NoReader agents={view.agents} onAgents={onAgents} />
          ) : (
            <Row
              title="Read by"
              setting={READER}
              detail={
                <>
                  One question, on {view?.choice?.model ? "the model you chose" : "a small model"}.
                  Up to 60 KB of your messages go to {reader?.agent.maker ?? "its maker"} with your
                  instruction files. What looks like a key is taken out first.
                </>
              }
            >
              <Readers view={view} chosen={reader?.key ?? ""} onChoose={(to) => void choose(to)} />
            </Row>
          )}
          {line ? (
            <Row
              title={line.title}
              setting="Last look"
              detail={
                full && !running
                  ? `${line.detail} Answer some of the rules before the next look.`
                  : line.detail
              }
            >
              {running ? (
                <InView />
              ) : (
                <button
                  type="button"
                  className="g-button g-button-ghost g-button-28"
                  onClick={() => (kept > 0 ? setForgetting(true) : void forget())}
                >
                  {kept > 0 ? "Forget these" : "Forget"}
                </button>
              )}
            </Row>
          ) : null}
        </Card>
        <Spoken words={line?.title ?? ""} from={looks} />
        {why ? (
          <div className="rules-notice" ref={bringIntoView}>
            <Notice
              tone="danger"
              role="alert"
              action={
                unread ? (
                  <button
                    className="g-button g-button-28"
                    type="button"
                    onClick={() => void read()}
                  >
                    Try again
                  </button>
                ) : null
              }
            >
              <p>{why}</p>
            </Notice>
          </div>
        ) : null}
        {parts.length > 0 ? (
          <ul className="g-card settings-group rules-list" ref={list} aria-label="Proposed rules">
            {parts.map((part) => (
              <li key={part.key} data-room="">
                {part.content}
              </li>
            ))}
            {proposals.length > 0 ? (
              <li className="g-card-row settings-row rules-add" data-room="">
                <p>
                  {blocked
                    ? "Save or discard your changes to the text above first."
                    : `${chosen === 0 ? "Choose the rules to add." : `${chosen} of ${proposals.length} chosen.`} You see each file before it changes.`}
                </p>
                <button
                  type="button"
                  // Unsaved changes above have the page's one filled button.
                  className={`g-button ${held ? "g-button-outline" : "g-button-primary"} g-button-28`}
                  disabled={chosen === 0 || blocked}
                  onClick={add}
                >
                  {chosen === 0 ? "Add rules" : `Add ${counted(chosen, "rule")}`}
                </button>
              </li>
            ) : null}
          </ul>
        ) : null}
        <MakeRoom list={list} order={parts.map((part) => part.key).join()} />
        {done ? (
          <div className="rules-notice" ref={bringIntoView}>
            <Notice tone="done" role="status">
              <p>{done}</p>
            </Notice>
          </div>
        ) : null}
        <Fold summary="What is read, and what stays here">
          <p>
            Ghost reads what you typed to agents. What they answered, side chats, deleted chats,
            attached files and pages stay out, and so does what Ghost or a linked bot sent.
            Passwords, keys, email addresses, long numbers and the values of your projects' secret
            variables are taken out on this computer. What you said more than once goes first.
          </p>
          <p>
            The agent gets that text as one question. It has no tools, no files and no web, and it
            counts as usage of that agent like any other question. Look again reads what you wrote
            since the last look.
          </p>
          <p>
            What comes back are proposals. Nothing is written until you add a rule and have seen the
            files. The proposals and your answers stay on this computer until you press Forget
            these.
          </p>
        </Fold>
      </Section>
      {place && adding ? (
        <ReviewDialog
          key={adding.at}
          api={api}
          target={place.target}
          snapshot={null}
          change={{ type: "add_rules", rules: place.rules }}
          choose={null}
          about={
            adding.places.length > 1
              ? `${place.name}, ${adding.at + 1} of ${adding.places.length}.`
              : `${place.name}.`
          }
          onClose={() => endAdding(adding.added)}
          onApplied={() => {
            const added = adding.added + place.rules.length;
            const ids = place.rules.map((rule) => rule.id);
            // Kept already, by the review itself.
            void save(
              (current) => withAdded(current, ids),
              async () => {},
            );
            onAdded();
            if (adding.at + 1 < adding.places.length)
              setAdding({ ...adding, at: adding.at + 1, added });
            else endAdding(added);
          }}
        />
      ) : null}
      {forgetting && view ? (
        <Modal title="Forget these rules?" onClose={() => setForgetting(false)}>
          <p className="instructions-lead">
            Ghost forgets{" "}
            {listNames([
              "its looks",
              ...(proposals.length > 0 ? ["the rules that wait"] : []),
              ...(view.refused > 0 ? [`the ${view.refused} you said No to`] : []),
            ])}
            . The next look reads the last 30 days again and may propose them again. Your
            instruction files stay as they are.
          </p>
          <div className="g-dialog-actions">
            <button className="g-button" type="button" onClick={() => setForgetting(false)}>
              Cancel
            </button>
            <button
              className="g-button g-button-primary"
              type="button"
              onClick={() => void forget()}
            >
              Forget
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}

/** Which agent reads the messages, on which model. */
function Readers({
  view,
  chosen,
  onChoose,
}: {
  readonly view: RulesView | null;
  readonly chosen: string;
  readonly onChoose: (choice: RulesChoice) => void;
}) {
  const offered = view ? readers(view.agents) : [];
  return (
    <Select
      className="g-select settings-select settings-control"
      aria-label="Read by"
      disabled={view === null}
      value={chosen}
      onChange={(event) => {
        const { value } = event.currentTarget;
        const reader = offered.find((known) => known.key === value);
        if (reader) onChoose(reader.choice);
      }}
    >
      {view ? null : <option value="">Looking for your agents…</option>}
      {offered.map((reader) => (
        <option key={reader.key} value={reader.key}>
          {reader.label}
        </option>
      ))}
    </Select>
  );
}

/** None of the agents that can be held to reading is here: which they are, and where to get one. */
function NoReader({
  agents,
  onAgents,
}: {
  readonly agents: readonly RulesAgent[];
  readonly onAgents?: () => void;
}) {
  const names = agents.map((agent) => agent.name);
  const which = names.length > 0 ? `: ${listNames(names)}` : "";
  const missing =
    names.length > 1 ? `${names.length > 2 ? "None" : "Neither"} of them is` : "It is not";
  return (
    <Row
      title="No agent here can read your messages"
      setting={READER}
      detail={`Ghost asks only an agent it can keep from tools, files and the web${which}. ${missing} ready on this computer.`}
    >
      {onAgents ? (
        <button type="button" className="g-button g-button-outline g-button-28" onClick={onAgents}>
          Open Agents
        </button>
      ) : null}
    </Row>
  );
}

/** That it goes on: a line along the foot of its row, which comes into view with it. */
function InView() {
  const line = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    line.current?.parentElement?.scrollIntoView({ block: "nearest" });
  }, []);
  return <span className="g-progress rules-progress" ref={line} aria-hidden="true" />;
}

/** Says how a look goes to who cannot see it: from the first one this page has seen on. */
function Spoken({ words, from }: { readonly words: string; readonly from: boolean }) {
  const [said, setSaid] = useState("");
  const began = useRef(false);
  useEffect(() => {
    began.current ||= from;
    if (began.current) setSaid(words);
  }, [words, from]);
  return (
    <p className="sr-only" role="status">
      {said}
    </p>
  );
}
