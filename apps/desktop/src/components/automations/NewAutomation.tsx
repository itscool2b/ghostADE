import { type FormEvent, useEffect, useId, useRef, useState } from "react";
import type { RemoteBotLink, Schedule } from "../../bindings";
import type { RemoteProject } from "../../lib/remote";
import { draftOf, NEW_SCHEDULE, type ScheduleDraft } from "../../lib/schedules";
import { Modal } from "../chat/Modal";
import {
  type AutomationDraft,
  AutomationSteps,
  NEW_AUTOMATION,
} from "../settings/RemoteAutomation";
import { StepDots } from "../settings/RemoteParts";
import {
  Outcome,
  type ScheduleWorld,
  useScheduleForm,
  WhatFields,
  WhenFields,
} from "./ScheduleForm";

/** What it takes to make one with an address (Settings > Remote access makes the same ones). */
export interface AddressMaker {
  readonly projects: readonly RemoteProject[];
  /** Turns remote access on first, where it is off. */
  readonly create: (name: string, project: string, instruction: string) => Promise<RemoteBotLink>;
  /** Remote access is off now. */
  readonly off: boolean;
  /** Why none can be made. */
  readonly refusal: string | null;
}

type Starts = "time" | "sent";
type Step = "starts" | "what" | "when" | "address";

const STEPS = ["What starts it", "What it does", "When it runs"] as const;

/** What was typed for one that is not made yet, here again when the dialog opens again. */
const unfinished: { schedule: ScheduleDraft | null; address: AutomationDraft | null } = {
  schedule: null,
  address: null,
};

/**
 * Makes an automation: first what starts it, a time or something a service sends, then its form,
 * a step at a time. Nothing is made before the last step. `copyOf` starts from a schedule that is
 * there and has no first step: it starts at a time as that one does.
 */
export function NewAutomation({
  world,
  copyOf = null,
  address,
  onSent,
  onMade,
  onClose,
}: {
  readonly world: ScheduleWorld;
  readonly copyOf?: Schedule | null;
  readonly address: AddressMaker;
  /** One with an address was chosen: whether one can be made is asked now. */
  readonly onSent: () => void;
  /** A schedule was made. */
  readonly onMade: (id: string) => void;
  readonly onClose: () => void;
}) {
  const [draft, setDraft] = useState<ScheduleDraft>(() =>
    copyOf ? draftOf(copyOf, true) : (unfinished.schedule ?? NEW_SCHEDULE),
  );
  const [sent, setSent] = useState<AutomationDraft>(() => unfinished.address ?? NEW_AUTOMATION);
  const { schedules, most } = world.list;
  const full =
    schedules.length >= most
      ? `You have ${most} schedules, which is the most. Delete one to add another.`
      : null;
  const [starts, setStarts] = useState<Starts>(() =>
    full !== null && address.refusal === null ? "sent" : "time",
  );
  const [step, setStep] = useState<Step>(copyOf ? "what" : "starts");
  const form = useScheduleForm(world, draft, setDraft);
  const refusal = starts === "time" ? full : address.refusal;
  const id = useId();

  useEffect(() => {
    if (copyOf === null) unfinished.schedule = draft.message.trim() === "" ? null : draft;
  }, [copyOf, draft]);
  useEffect(() => {
    unfinished.address = sent.instruction.trim() === "" ? null : sent;
  }, [sent]);

  // A new step takes the keyboard to its first question.
  const shown = useRef(step);
  useEffect(() => {
    if (shown.current === step) return;
    shown.current = step;
    document.querySelector<HTMLElement>(".automation-new [data-autofocus]:not(:disabled)")?.focus();
  }, [step]);

  const steps = copyOf ? STEPS.slice(1) : STEPS;
  const create = async () => {
    const made = await form.save();
    if (made === null) return;
    if (copyOf === null) unfinished.schedule = null;
    onMade(made);
    onClose();
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (step === "starts") {
      if (refusal === null) setStep(starts === "time" ? "what" : "address");
    } else if (step === "what") {
      if (form.said) setStep("when");
    } else if (form.ready) void create();
  };

  return (
    <Modal
      title="New automation"
      size="md"
      className="g-dialog-stepped automation-new"
      waits={copyOf !== null && !form.known}
      onClose={onClose}
    >
      {step === "address" ? (
        <AutomationSteps
          projects={address.projects}
          create={async (name, project, instruction) => {
            const link = await address.create(name, project, instruction);
            unfinished.address = null;
            return link;
          }}
          draft={sent}
          onDraft={setSent}
          before={STEPS.slice(0, 1)}
          onBack={() => setStep("starts")}
          onClose={onClose}
        />
      ) : (
        <form className="remote-form" data-testid="automation-form" onSubmit={submit}>
          {step === "starts" ? (
            // In a box of its own, as a question is (QuestionGroup.tsx).
            <div>
              <fieldset className="remote-levels">
                <legend>{STEPS[0]}</legend>
                <div className="g-choices">
                  <label className="g-choice">
                    <input
                      type="radio"
                      name={`${id}-starts`}
                      data-testid="automation-starts-time"
                      data-autofocus={starts === "time" ? "" : undefined}
                      checked={starts === "time"}
                      disabled={starts !== "time" && full !== null}
                      onChange={() => setStarts("time")}
                    />
                    <span className="g-choice-text">
                      <span className="g-choice-name">A time</span>
                      <span className="g-choice-line">
                        {full ??
                          "Every morning, on weekdays or every few hours, while Ghost is open on this computer."}
                      </span>
                    </span>
                  </label>
                  <label className="g-choice">
                    <input
                      type="radio"
                      name={`${id}-starts`}
                      data-testid="automation-starts-sent"
                      data-autofocus={starts === "sent" ? "" : undefined}
                      checked={starts === "sent"}
                      disabled={starts !== "sent" && address.refusal !== null}
                      onChange={() => {
                        setStarts("sent");
                        onSent();
                      }}
                    />
                    <span className="g-choice-text">
                      <span className="g-choice-name">Something that is sent</span>
                      <span className="g-choice-line">
                        {address.refusal ??
                          `A service calls an address: a failed build, a new issue, an alert.${
                            address.off ? " Making one turns remote access on." : ""
                          }`}
                      </span>
                    </span>
                  </label>
                </div>
              </fieldset>
            </div>
          ) : step === "what" ? (
            <WhatFields form={form} />
          ) : (
            <>
              <WhenFields form={form} />
              <Outcome form={form} />
            </>
          )}
          <div className="g-dialog-actions">
            <StepDots steps={steps} at={STEPS_AT[step] - (copyOf ? 1 : 0)} />
            {step === "starts" || (step === "what" && copyOf) ? (
              <button className="g-button" type="button" onClick={onClose}>
                Cancel
              </button>
            ) : (
              <button
                className="g-button"
                type="button"
                disabled={form.busy}
                onClick={() => setStep(step === "when" ? "what" : "starts")}
              >
                Back
              </button>
            )}
            {step === "when" ? (
              <button
                className="g-button g-button-primary"
                type="submit"
                data-testid="schedule-create"
                disabled={!form.ready}
              >
                Create schedule
              </button>
            ) : (
              <button
                className="g-button g-button-primary"
                type="submit"
                data-testid="automation-next"
                disabled={step === "starts" ? refusal !== null : !form.said}
              >
                Next
              </button>
            )}
          </div>
        </form>
      )}
    </Modal>
  );
}

/** Where a step of a schedule stands among them; what follows an address counts its own. */
const STEPS_AT: Readonly<Record<Exclude<Step, "address">, number>> = {
  starts: 0,
  what: 1,
  when: 2,
};
