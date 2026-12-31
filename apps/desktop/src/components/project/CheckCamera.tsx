import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { type BrowserEvent, type CheckPage, type CheckPicture, commands } from "../../bindings";
import { BROWSER_EVENT } from "../../lib/browser";
import { errorMessage } from "../../lib/errors";
import { inTauri, settle } from "../../lib/ipc";
import { ZoomImage } from "../chat/ChatImages";
import { Modal } from "../chat/Modal";
import { Card, Fold, Notice, Row, Section, Switch } from "../settings/SettingsRow";

/** A page may go away while the dialog is open. The command checks again when pressed. */
export function CheckCamera({ chat }: { readonly chat: string }) {
  const [page, set] = useState<CheckPage | null>(null);
  const [error, fail] = useState("");
  const [busy, working] = useState(false);
  const revision = useRef(0);
  const refresh = useCallback(async () => {
    const at = ++revision.current;
    const next = await settle(commands.checksCamera(chat, null, null, null)).catch(() => null);
    if (at === revision.current) set(next);
  }, [chat]);
  useEffect(() => {
    if (!inTauri()) return;
    let live = true;
    void refresh();
    const stop = listen<BrowserEvent>(BROWSER_EVENT, ({ payload }) => {
      if (
        live &&
        (payload.type === "status" || (payload.type === "chat" && payload.browser.chat_id === chat))
      )
        void refresh();
    }).catch(() => undefined);
    return () => {
      live = false;
      revision.current++;
      void stop.then((off) => off?.());
    };
  }, [chat, refresh]);
  useEffect(() => {
    if (!page?.on) return;
    const id = window.setInterval(() => void refresh(), 30_000);
    return () => window.clearInterval(id);
  }, [page?.on, refresh]);
  const choose = async (on: boolean) => {
    if (!page || busy) return;
    working(true);
    fail("");
    revision.current++;
    try {
      await settle(commands.checksCamera(chat, on, page.tab_id, page.origin));
    } catch (error) {
      fail(errorMessage(error));
    } finally {
      await refresh();
      working(false);
    }
  };
  if (!page) return error ? <Notice tone="warning">{error}</Notice> : null;
  return (
    <Section title="Browser">
      <Card>
        <Row
          title="Save pictures after checks"
          detail={`For one hour, keep pictures of this tab at ${page.origin} in this chat.`}
        >
          <Switch
            checked={page.on}
            label="Save pictures after checks"
            disabled={busy}
            onChange={(on) => void choose(on)}
          />
        </Row>
      </Card>
      <Fold summary="What gets saved">
        Pictures can include private information on the page. Ghost keeps up to five for this chat
        on this computer. Switching tabs or leaving this site stops capture.
      </Fold>
      {error ? <Notice tone="warning">{error}</Notice> : null}
    </Section>
  );
}

/** A check picture is never added to a message, sent to the agent or included in an event. */
export function CheckPhoto({ id, size }: { readonly id: string; readonly size: CheckPicture }) {
  const [url, set] = useState("");
  const [open, show] = useState(false);
  useEffect(() => {
    let live = true;
    void settle(commands.checksPicture(id))
      .then((value) => {
        if (live && value.startsWith("data:image/jpeg;base64,")) set(value);
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [id]);
  if (!url) return null;
  return (
    <span className="chat-image check-photo">
      <button
        type="button"
        className="chat-image-open"
        aria-haspopup="dialog"
        aria-label="View page after checks"
        onClick={() => show(true)}
      >
        <img src={url} width={size.width} height={size.height} decoding="async" alt="" />
      </button>
      {open ? (
        <Modal
          title="Page after checks"
          size="lg"
          className="chat-image-dialog"
          onClose={() => show(false)}
        >
          <ZoomImage width={size.width} height={size.height}>
            <img
              src={url}
              width={size.width}
              height={size.height}
              alt="Project page after checks"
            />
          </ZoomImage>
        </Modal>
      ) : null}
    </span>
  );
}
