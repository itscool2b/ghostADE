import { type KeyboardEvent, useEffect, useState } from "react";
import { commands } from "../../bindings";
import { inTauri } from "../../lib/ipc";
import type { Preferences } from "../settings/preferences";
import { Card, Row, Section, Switch } from "../settings/SettingsRow";

/** Avoid AltGr, unmodified characters and common single-modifier editing shortcuts. Rust
 * validates again and reserves the new keys before the preference is changed. */
export function keysOf(
  event: Pick<KeyboardEvent, "ctrlKey" | "altKey" | "metaKey" | "shiftKey" | "code">,
  mac: boolean,
) {
  const mods = [
    event.ctrlKey ? "Ctrl" : "",
    event.metaKey ? "Command" : "",
    event.altKey ? "Alt" : "",
    event.shiftKey ? "Shift" : "",
  ].filter(Boolean);
  if (
    event.code === "Space" &&
    ((mac && mods.join("+") === "Alt") || (event.ctrlKey && event.altKey))
  )
    return [...mods, "Space"].join("+");
  if (
    !/^Key[A-Z]$/.test(event.code) ||
    event.altKey ||
    !(event.ctrlKey || event.metaKey) ||
    !event.shiftKey
  )
    return null;
  return [...mods, event.code.slice(-1)].join("+");
}

export function QuickSettings({ prefs, mac }: { prefs: Preferences; mac: boolean }) {
  const saved = prefs.shown?.general.quick_shortcut ?? null;
  const [attempted, trying] = useState(false);
  const [recording, record] = useState(false);
  const [error, report] = useState<string | null>(null);
  const [status, read] = useState<string | null>(null);
  useEffect(() => {
    if (!inTauri() || !prefs.saved) return;
    let live = true;
    void commands.quickStatus().then(
      (value) => {
        if (live) read(value);
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [prefs.saved]);
  const change = (shortcut: string | null) => {
    report(null);
    record(false);
    trying(!!shortcut);
    prefs.change({ type: "quick_shortcut", shortcut });
  };
  const keys = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (!recording || event.key === "Tab") return;
    event.preventDefault();
    event.stopPropagation();
    if (event.key === "Escape") {
      record(false);
      report(null);
      return;
    }
    if (event.repeat || ["Shift", "Alt", "Control", "Meta"].includes(event.key)) return;
    const next = keysOf(event, mac);
    if (next) change(next);
    else
      report(
        mac
          ? "Press Option+Space or Command+Shift and a letter."
          : "Press Ctrl+Alt+Space or Ctrl+Shift and a letter.",
      );
  };
  return (
    <Section title="Quick window" setting="Quick window">
      <Card>
        <Row
          title="Start a chat from anywhere"
          detail="Open a small message box while Ghost is running, even in the tray."
        >
          <Switch
            label="Quick window"
            checked={!!saved}
            disabled={!prefs.saved || (!saved && !!status)}
            onChange={(on) => change(on ? (mac ? "Alt+Space" : "Ctrl+Alt+Space") : null)}
          />
        </Row>
        {saved || attempted ? (
          <Row
            title="Shortcut"
            detail={
              recording ? "Press your keys. Escape cancels." : "Choose keys that no other app uses."
            }
          >
            <button
              type="button"
              className="g-button g-button-28"
              aria-label="Change quick window shortcut"
              aria-pressed={recording}
              onClick={() => {
                record(!recording);
                report(null);
              }}
              onKeyDown={keys}
              onBlur={() => record(false)}
            >
              {recording
                ? "Listening…"
                : !saved
                  ? "Choose keys"
                  : saved.replace("Alt", mac ? "Option" : "Alt").replaceAll("+", " + ")}
            </button>
          </Row>
        ) : null}
      </Card>
      {error || status ? (
        <p className="ui-error" role="alert">
          {error ?? status}
        </p>
      ) : null}
    </Section>
  );
}
