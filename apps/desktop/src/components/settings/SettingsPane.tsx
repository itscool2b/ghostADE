import type { ReactNode } from "react";
import { Kept } from "../Kept";
import { Hold, useHeld } from "../whole";
import type { Page } from "./settingsIndex";

/**
 * One page of Settings, drawn once it is whole (whole.tsx). It is laid out from its first frame, so
 * the row a search opened can be brought into view and be given the keyboard meanwhile
 * (lib/keepInView.ts).
 */
export function SettingsPane({
  id,
  hidden,
  children,
}: {
  readonly id: Page;
  readonly hidden: boolean;
  readonly children: ReactNode;
}) {
  const { waits, hold } = useHeld();
  return (
    <Hold.Provider value={hold}>
      <Kept
        className="settings-page"
        data-settings-page={id}
        data-waits={waits ? "" : undefined}
        away={hidden}
      >
        {children}
      </Kept>
    </Hold.Provider>
  );
}
