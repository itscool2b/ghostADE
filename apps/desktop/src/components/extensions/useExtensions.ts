import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useRef, useState } from "react";
import { commands, type ExtensionList } from "../../bindings";
import { errorMessage } from "../../lib/errors";
import { inTauri, settle } from "../../lib/ipc";

export function useExtensions() {
  const [data, set] = useState<ExtensionList | null>(null);
  const [error, fail] = useState("");
  const [busy, working] = useState(false);
  const serial = useRef(0);
  const refresh = useCallback(async () => {
    const at = ++serial.current;
    try {
      const next = await settle(commands.extensionList());
      if (at === serial.current) set(next);
    } catch (err) {
      if (at === serial.current) fail(errorMessage(err));
    }
  }, []);
  useEffect(() => {
    if (!inTauri()) return;
    let active = true;
    const off = listen("ghost-extensions-changed", () => {
      if (active) void refresh();
    }).catch((err: unknown) => {
      if (active) fail(errorMessage(err));
      return null;
    });
    void refresh();
    return () => {
      active = false;
      serial.current++;
      void off.then((stop) => stop?.()).catch(() => {});
    };
  }, [refresh]);
  const act = useCallback(
    async (work: () => Promise<unknown>) => {
      working(true);
      fail("");
      try {
        await work();
        await refresh();
        return true;
      } catch (err) {
        fail(errorMessage(err));
        return false;
      } finally {
        working(false);
      }
    },
    [refresh],
  );
  return { data, error, busy, act, fail };
}
export type ExtensionState = ReturnType<typeof useExtensions>;
