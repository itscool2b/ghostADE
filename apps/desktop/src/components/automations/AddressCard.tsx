import { Webhook } from "lucide-react";
import { useState } from "react";
import type { RemoteAutomation, RemoteBotLink, RemoteStatus } from "../../bindings";
import { ago, type RemoteApi } from "../../lib/remote";
import { EnvelopeDrawing } from "../art/Drawings";
import { ReaddressedDialog } from "../settings/RemoteAutomation";
import { OpenRow, usage } from "../settings/RemotePanel";
import { Card, Empty, State } from "../settings/SettingsRow";

const day = (at: number) => new Date(at).toLocaleDateString(undefined, { dateStyle: "medium" });

/**
 * The automations that start when something is sent to their address (docs/remote-sessions.md,
 * "Automations"), as Settings > Remote access and the Automations page both show them: a row says
 * how one stands and opens to say what its agent is told, with Renew and Remove. A new address is
 * shown once.
 */
export function AddressCard({
  automations,
  projectName,
  paused,
  now,
  opened,
  onToggle,
  none = "No automations",
  api,
  run,
}: {
  readonly automations: readonly RemoteAutomation[];
  readonly projectName: (id: string) => string;
  /** The relay does not serve this one now. */
  readonly paused: (id: string) => boolean;
  readonly now: number;
  /** The rows that are open, by the automation's id. */
  readonly opened: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
  /** What it says while there is none. */
  readonly none?: string;
  readonly api: Pick<RemoteApi, "renewBot" | "removeBot" | "status">;
  /** Does something, and shows how remote access stands after it, or why it failed. */
  readonly run: (action: () => Promise<RemoteStatus>) => Promise<void>;
}) {
  /** One's new address, after renewing it. */
  const [renewed, setRenewed] = useState<RemoteBotLink | null>(null);
  return (
    <>
      {automations.length > 0 ? (
        <Card>
          {automations.map((automation) => (
            <OpenRow
              key={automation.id}
              id={`automation:${automation.id}`}
              name={automation.name}
              open={opened.has(automation.id)}
              onToggle={() => onToggle(automation.id)}
              chip={paused(automation.id) ? <span className="g-chip">Paused</span> : undefined}
              mark={<Webhook size={18} />}
              state={
                automation.expires_at <= now ? (
                  <State tone="off">Expired after 90 days unused. Renew it to use it again.</State>
                ) : automation.last_error ? (
                  <State tone="red">Could not start the last task: {automation.last_error}</State>
                ) : (
                  <State tone={automation.last_used_at === null ? "off" : "green"}>
                    In {projectName(automation.project)}
                    {automation.last_used_at === null
                      ? ". Not used yet"
                      : `. Last used ${ago(automation.last_used_at, now)}${usage(automation)}`}
                  </State>
                )
              }
            >
              <dl className="g-facts">
                <dt>Its agent is told</dt>
                <dd className="remote-instruction">{automation.instruction}</dd>
                <dt>What is sent</dt>
                <dd>Handed to the agent as data. It is never an instruction.</dd>
                <dt>Made</dt>
                <dd>
                  {day(automation.created_at)}. Stops working on {day(automation.expires_at)} if it
                  goes unused.
                </dd>
              </dl>
              <div className="g-actions">
                <button
                  className="g-button g-button-outline g-button-28"
                  type="button"
                  aria-label={`Renew, ${automation.name}`}
                  onClick={() =>
                    void run(async () => {
                      setRenewed(await api.renewBot(automation.id));
                      return api.status();
                    })
                  }
                >
                  Renew
                </button>
                <button
                  className="g-button g-button-ghost g-button-28 remote-remove"
                  type="button"
                  aria-label={`Remove ${automation.name}`}
                  onClick={() => void run(() => api.removeBot(automation.id))}
                >
                  Remove
                </button>
              </div>
            </OpenRow>
          ))}
        </Card>
      ) : (
        <Empty title={none} art={<EnvelopeDrawing />}>
          Make one for a webhook from GitHub, your CI or a monitor.
        </Empty>
      )}
      {renewed ? <ReaddressedDialog link={renewed} onClose={() => setRenewed(null)} /> : null}
    </>
  );
}
