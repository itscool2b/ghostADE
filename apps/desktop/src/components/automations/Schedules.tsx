import { AgentMark, PixelLoader } from "@ghost/ui/graphite";
import { Copy, Pencil, Play, Trash2 } from "lucide-react";
import { useRef, useState } from "react";
import type { Schedule, ScheduleRun } from "../../bindings";
import { errorMessage } from "../../lib/errors";
import { bringIntoView } from "../../lib/hooks";
import { going, lastWords, remark, rowWords, type SchedulesStore } from "../../lib/schedules";
import { AutomationsDrawing } from "../art/Drawings";
import { Modal } from "../chat/Modal";
import { RowMenu, type RowMenuHandle } from "../RowMenu";
import { Card, Empty, State, Switch } from "../settings/SettingsRow";
import type { ScheduleWorld } from "./ScheduleForm";

/** The dot of a run that is not working: what it says is beside it. */
const TONE = {
  queued: "amber",
  needs_you: "volt",
  done: "green",
  failed: "red",
  stopped: "off",
} as const;

/** How a run stands: the sign of a chat that works while it does, else a dot; and the words. */
function LastRun({ run, now }: { readonly run: ScheduleRun; readonly now: number }) {
  const words = lastWords(run, now);
  return run.state === "starting" || run.state === "working" ? (
    <span className="g-state settings-state automation-working">
      <PixelLoader size={12} tempo="tool" />
      {words}
    </span>
  ) : (
    <State tone={TONE[run.state]}>{words}</State>
  );
}

/**
 * One schedule: what it is called, when it starts and where, how its last run went (a press opens
 * its chat) and its switch; the rest is in its menu, which a right-click on the row opens too. What
 * a press could not do is said under the row until the next press.
 */
function ScheduleRow({
  schedule,
  world,
  now,
  full,
  fresh,
  onOpenChat,
  onEdit,
  onDuplicate,
  onDelete,
}: {
  readonly schedule: Schedule;
  readonly world: ScheduleWorld;
  readonly now: number;
  /** There are as many as there may be: no copy can be made. */
  readonly full: boolean;
  /** It was just made: it comes into view. */
  readonly fresh: boolean;
  readonly onOpenChat: (id: string) => void;
  readonly onEdit: () => void;
  readonly onDuplicate: () => void;
  readonly onDelete: () => void;
}) {
  const { store } = world;
  const menu = useRef<RowMenuHandle>(null);
  const [refused, setRefused] = useState<string | null>(null);
  /** What the switch was turned to, shown until the list says so. */
  const [wanted, setWanted] = useState<boolean | null>(null);
  /** Asked to start, and not there in the list yet. */
  const [asked, setAsked] = useState(false);
  const press = async (action: () => Promise<unknown>) => {
    setRefused(null);
    try {
      await store.change(action);
    } catch (failure) {
      setRefused(errorMessage(failure));
    }
  };
  const said = remark(schedule, now);
  const several =
    (world.places.find((place) => place.project.id === schedule.project_id)?.folders.length ?? 0) >
    1;
  const { last } = schedule;
  const chat = last?.chat_id ?? null;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: a right-click opens the menu its button opens.
    <div
      ref={fresh ? bringIntoView : null}
      className="g-card-row settings-row automation-row"
      data-testid="schedule"
      data-schedule={schedule.id}
      onContextMenu={(event) => {
        // A field's own menu stays: nothing here is one.
        event.preventDefault();
        menu.current?.open();
      }}
    >
      <div className="g-card-text">
        <span className="g-tile-mark" aria-hidden="true">
          <AgentMark agent={schedule.agent_id} size={18} />
        </span>
        <div>
          <strong className="g-card-name">{schedule.name}</strong>
          <span className="g-card-line">{rowWords(schedule, several, now)}</span>
          {said ? (
            <span className="g-card-line automation-remark">
              <State tone={said.tone}>{said.text}</State>
            </span>
          ) : null}
        </div>
      </div>
      <span className="g-card-aside">
        {last === null ? (
          <span className="automation-last">Not run yet</span>
        ) : chat === null ? (
          <span className="automation-last">
            <LastRun run={last} now={now} />
          </span>
        ) : (
          <button
            type="button"
            className="g-button g-button-ghost g-button-28 automation-last"
            data-testid="schedule-last"
            aria-label={`${lastWords(last, now)}, ${schedule.name}: open its chat`}
            onClick={() => onOpenChat(chat)}
          >
            <LastRun run={last} now={now} />
          </button>
        )}
        <Switch
          label={schedule.name}
          testId="schedule-enabled"
          checked={wanted ?? schedule.enabled}
          disabled={false}
          onChange={(enabled) => {
            setWanted(enabled);
            void press(() => store.api.enable(schedule.id, enabled)).finally(() => setWanted(null));
          }}
        />
        <RowMenu
          handle={menu}
          label={`More for ${schedule.name}`}
          testId="schedule-more"
          items={[
            {
              label: "Run now",
              icon: Play,
              disabled: asked || going(schedule),
              testId: "schedule-run",
              onSelect: () => {
                setAsked(true);
                void press(() => store.api.run(schedule.id)).finally(() => setAsked(false));
              },
            },
            { label: "Edit", icon: Pencil, testId: "schedule-edit-open", onSelect: onEdit },
            {
              label: "Duplicate",
              icon: Copy,
              disabled: full,
              testId: "schedule-duplicate",
              onSelect: onDuplicate,
            },
            { label: "end", separator: true },
            {
              label: "Delete…",
              icon: Trash2,
              danger: true,
              testId: "schedule-delete",
              onSelect: onDelete,
            },
          ]}
        />
      </span>
      {refused ? (
        <p className="g-card-span ui-error" role="alert">
          {refused}
        </p>
      ) : null}
    </div>
  );
}

/** The card of every schedule, oldest first, or what it is for while there is none. */
export function Schedules({
  world,
  now,
  fresh,
  onOpenChat,
  onEdit,
  onDuplicate,
}: {
  readonly world: ScheduleWorld;
  readonly now: number;
  /** The one that was just made, by id. */
  readonly fresh: string | null;
  readonly onOpenChat: (id: string) => void;
  readonly onEdit: (id: string) => void;
  readonly onDuplicate: (schedule: Schedule) => void;
}) {
  const { schedules, most } = world.list;
  const [deleting, setDeleting] = useState<string | null>(null);
  const doomed = schedules.find((schedule) => schedule.id === deleting) ?? null;
  const full = schedules.length >= most;
  return (
    <>
      {schedules.length > 0 ? (
        <Card testId="schedules">
          {schedules.map((schedule) => (
            <ScheduleRow
              key={schedule.id}
              schedule={schedule}
              world={world}
              now={now}
              full={full}
              fresh={fresh === schedule.id}
              onOpenChat={onOpenChat}
              onEdit={() => onEdit(schedule.id)}
              onDuplicate={() => onDuplicate(schedule)}
              onDelete={() => setDeleting(schedule.id)}
            />
          ))}
        </Card>
      ) : (
        <Empty title="Nothing on a schedule" art={<AutomationsDrawing />}>
          Have an agent look at the new issues every morning, or tidy up on Fridays.
        </Empty>
      )}
      {full ? (
        <p className="settings-footnote">
          That is {most} schedules, the most there can be. Delete one to add another.
        </p>
      ) : null}
      {doomed ? (
        <DeleteSchedule schedule={doomed} store={world.store} onClose={() => setDeleting(null)} />
      ) : null}
    </>
  );
}

function DeleteSchedule({
  schedule,
  store,
  onClose,
}: {
  readonly schedule: Schedule;
  readonly store: SchedulesStore;
  readonly onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  return (
    <Modal title="Delete this schedule?" onClose={onClose} closeDisabled={busy}>
      <p>
        {schedule.name} does not start again. The chats it started stay
        {going(schedule) ? ", and the one that works now goes on" : ""}.
      </p>
      {error ? (
        <p className="ui-error" role="alert">
          {error}
        </p>
      ) : null}
      <div className="g-dialog-actions">
        <button
          type="button"
          className="g-button"
          data-autofocus=""
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </button>
        <button
          type="button"
          className="g-button g-button-danger"
          data-testid="schedule-delete-now"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setError(null);
            try {
              await store.change(() => store.api.remove(schedule.id));
              onClose();
              // Its row went with it, and the menu that had the keyboard: the page takes it.
              requestAnimationFrame(() =>
                document
                  .querySelector<HTMLElement>(".automations .overlay-page")
                  ?.focus({ preventScroll: true }),
              );
            } catch (failure) {
              setError(errorMessage(failure));
              setBusy(false);
            }
          }}
        >
          Delete
        </button>
      </div>
    </Modal>
  );
}
