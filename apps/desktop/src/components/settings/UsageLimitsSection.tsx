import type { GeneralPreferences } from "../../bindings";
import { DEFAULT_GENERAL } from "../../lib/setup";
import { Select } from "../Select";
import type { Preferences } from "./preferences";
import { Card, Row, Section } from "./SettingsRow";

/**
 * What a usage limit that stops a chat does. Two answers are saved, whether another account takes
 * over and whether the chat goes on by itself once the limit resets, and the row shows them as one
 * choice. Who had chosen another account before Ghost could wait keeps just that.
 */
export const AFTER_LIMIT = [
  {
    value: "ask",
    label: "Ask me",
    detail: "The chat waits for you.",
    another_account: false,
    wait: false,
  },
  {
    value: "wait",
    label: "Wait and go on",
    detail: "It goes on by itself once the limit resets.",
    another_account: false,
    wait: true,
  },
  {
    value: "account-ask",
    label: "Another account, then ask",
    detail: "It moves to the account with the most room, or waits for you.",
    another_account: true,
    wait: false,
  },
  {
    value: "account-wait",
    label: "Another account, then wait",
    detail: "It moves to the account with the most room, or goes on after the reset.",
    another_account: true,
    wait: true,
  },
] as const;

/** The choice the two saved answers make. */
export function afterLimit(general: GeneralPreferences): (typeof AFTER_LIMIT)[number] {
  return (
    AFTER_LIMIT.find(
      (choice) =>
        choice.another_account === general.continue_on_another_account &&
        choice.wait === general.wait_for_limit_reset,
    ) ?? AFTER_LIMIT[0]
  );
}

/**
 * Settings > Agents, under the agents: what happens when an account reaches its usage limit. The
 * person is asked by default: a second account may be a work account, and a chat that goes on by
 * itself uses the account while nobody looks (docs/agent-accounts.md).
 */
export function UsageLimitsSection({ prefs }: { readonly prefs: Preferences }) {
  const chosen = afterLimit(prefs.shown?.general ?? DEFAULT_GENERAL);
  return (
    <Section title="Usage limits">
      <Card>
        <Row title="When a usage limit stops a chat" detail={chosen.detail}>
          <Select
            className="g-select settings-control settings-select"
            aria-label="When a usage limit stops a chat"
            data-testid="settings-after-limit"
            value={chosen.value}
            disabled={!prefs.saved}
            onChange={(event) => {
              const next = AFTER_LIMIT.find((choice) => choice.value === event.currentTarget.value);
              if (next)
                prefs.change({
                  type: "after_limit",
                  another_account: next.another_account,
                  wait: next.wait,
                });
            }}
          >
            {AFTER_LIMIT.map((choice) => (
              <option key={choice.value} value={choice.value}>
                {choice.label}
              </option>
            ))}
          </Select>
        </Row>
      </Card>
    </Section>
  );
}
