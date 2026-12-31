import { useCallback, useEffect, useMemo, useState } from "react";
import { commands, type ExtensionCard } from "../../bindings";
import { errorMessage } from "../../lib/errors";
import { settle } from "../../lib/ipc";
import type { PaletteCommand } from "../chat/CommandPalette";
import { Notice } from "../settings/SettingsRow";
import "./extensions.css";
import { useExtensions } from "./useExtensions";

export function useExtensionChat(chatId: string) {
  const { data, act, error, fail } = useExtensions();
  const [cards, show] = useState<ExtensionCard[]>([]);
  const [message, say] = useState("");
  const [dismissed, hide] = useState(false);
  useEffect(() => {
    show([]);
    say("");
    hide(false);
  }, []);
  useEffect(() => {
    if (!data?.on) {
      show([]);
      return;
    }
    let current = true;
    void settle(commands.extensionCards(chatId)).then(
      (rows) => {
        if (current) show(rows);
      },
      (err) => {
        if (current) fail(errorMessage(err));
      },
    );
    return () => {
      current = false;
    };
  }, [data, chatId, fail]);
  const run = useCallback(
    (id: string, command: string) => {
      hide(false);
      say("Running extension…");
      void act(async () => {
        const reply = await settle(commands.extensionPress(id, command, chatId));
        if (reply.copy != null) await navigator.clipboard.writeText(reply.copy);
        say(
          reply.message ??
            (reply.copy != null
              ? "Copied to the clipboard."
              : reply.card
                ? ""
                : reply.outcome === "done"
                  ? "Extension finished."
                  : "The extension stopped. See its log in Settings."),
        );
      });
    },
    [act, chatId],
  );
  const entries = useMemo(() => {
    const palette: PaletteCommand[] = [],
      menu: PaletteCommand[] = [];
    for (const { on, file } of data?.extensions ?? []) {
      if (!on) continue;
      for (const cmd of file.commands) {
        const row = {
          id: `extension-${file.id}/${cmd.id}`,
          title: cmd.title,
          detail: file.name,
          run: () => run(file.id, cmd.id),
        };
        if (cmd.places.includes("chat")) menu.push(row);
        if (cmd.places.includes("palette")) palette.push(row);
      }
    }
    return { menu, palette };
  }, [data, run]);
  const line = error || message;
  return {
    ...entries,
    notice: data?.on ? (
      <>
        {!dismissed && line ? (
          <Notice
            role={error ? "alert" : "status"}
            action={
              <button
                className="g-button g-button-outline g-button-28"
                type="button"
                onClick={() => hide(true)}
              >
                Dismiss
              </button>
            }
          >
            {line}
          </Notice>
        ) : null}
        {cards
          .filter((card) => card.chat_id === chatId)
          .map((card) => (
            <Notice
              key={card.extension_id}
              action={
                <button
                  className="g-button g-button-outline g-button-28"
                  type="button"
                  onClick={() => {
                    hide(false);
                    say("");
                    void act(() => settle(commands.extensionDropCard(chatId, card.extension_id)));
                  }}
                >
                  Dismiss
                </button>
              }
            >
              <strong>{card.extension}</strong>
              <div className="extension-card-text">{card.markdown}</div>
              {card.cut ? "Output shortened." : null}
            </Notice>
          ))}
      </>
    ) : null,
  };
}
