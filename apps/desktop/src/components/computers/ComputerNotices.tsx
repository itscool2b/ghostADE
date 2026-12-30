import { Monitor } from "lucide-react";
import type { OtherComputer } from "../../bindings";
import { waitsThere } from "../../lib/computers";
import { Toast } from "../chat/Banners";
import type { NoticeItem } from "../chat/Notifications";
import { closePopover } from "../chat/Popover";

/**
 * What waits for the person on other computers, as rows of the bell: which computer, and what its
 * agent wants. Open goes to that chat there. A row goes by itself once it is answered, on whichever
 * of the two that is.
 */
export function computerNotices(
  computers: readonly OtherComputer[] | null,
  onOpen: (computer: string, chat: string | null) => void,
): NoticeItem[] {
  return waitsThere(computers ?? []).map(({ key, title, target }) => ({
    key,
    node: (
      <Toast
        testId="computer-notice"
        mark={<Monitor size={16} />}
        title={title}
        actions={
          <button
            type="button"
            className="g-button g-button-24"
            onClick={(event) => {
              closePopover(event.currentTarget);
              onOpen(target.computer, target.chat);
            }}
          >
            Open
          </button>
        }
      />
    ),
  }));
}
