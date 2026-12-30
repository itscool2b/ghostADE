import { useId, useState } from "react";
import type { Schedule } from "../../bindings";
import { draftOf } from "../../lib/schedules";
import { Modal } from "../chat/Modal";
import { Notice } from "../settings/SettingsRow";
import {
  Outcome,
  type ScheduleWorld,
  useScheduleForm,
  WhatFields,
  WhenFields,
} from "./ScheduleForm";

const TABS = [
  { id: "what", label: "What it does" },
  { id: "when", label: "When it runs" },
] as const;
type Tab = (typeof TABS)[number]["id"];

/**
 * Changes a schedule: the two steps it was made in, as two tabs, over the one line that says what
 * will happen. Saving one that Ghost had switched off switches it on again.
 */
export function EditSchedule({
  world,
  schedule,
  onClose,
}: {
  readonly world: ScheduleWorld;
  readonly schedule: Schedule;
  readonly onClose: () => void;
}) {
  const [draft, setDraft] = useState(() => draftOf(schedule));
  const [tab, setTab] = useState<Tab>("what");
  const form = useScheduleForm(world, draft, setDraft, schedule);
  const id = useId();
  return (
    <Modal
      title="Edit schedule"
      size="md"
      className="g-dialog-stepped"
      waits={!form.known}
      onClose={onClose}
    >
      <form
        className="remote-form"
        data-testid="schedule-edit"
        onSubmit={async (event) => {
          event.preventDefault();
          if (form.ready && (await form.save()) !== null) onClose();
        }}
      >
        {schedule.stopped ? (
          <Notice tone="warning">Ghost switched it off. {schedule.stopped.text}</Notice>
        ) : null}
        <div>
          <div className="g-tabs" role="tablist" aria-label="Edit schedule">
            {TABS.map((entry, at) => (
              <button
                key={entry.id}
                type="button"
                role="tab"
                id={`${id}-${entry.id}`}
                className="g-segment"
                aria-selected={tab === entry.id}
                aria-controls={`${id}-panel`}
                tabIndex={tab === entry.id ? 0 : -1}
                onClick={() => setTab(entry.id)}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowRight" && event.key !== "ArrowLeft") return;
                  event.preventDefault();
                  const other = TABS[1 - at];
                  if (!other) return;
                  setTab(other.id);
                  document.getElementById(`${id}-${other.id}`)?.focus();
                }}
              >
                {entry.label}
              </button>
            ))}
          </div>
        </div>
        <div
          className="remote-form"
          role="tabpanel"
          id={`${id}-panel`}
          aria-labelledby={`${id}-${tab}`}
        >
          {tab === "what" ? <WhatFields form={form} /> : <WhenFields form={form} />}
        </div>
        <Outcome form={form} />
        <div className="g-dialog-actions">
          <button type="button" className="g-button" onClick={onClose}>
            Cancel
          </button>
          <button
            type="submit"
            className="g-button g-button-primary"
            data-testid="schedule-save"
            disabled={!form.ready}
          >
            {schedule.stopped ? "Save and switch on" : "Save"}
          </button>
        </div>
      </form>
    </Modal>
  );
}
