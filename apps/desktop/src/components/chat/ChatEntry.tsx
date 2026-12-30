import { Ellipsis } from "lucide-react";
import { type ReactNode, useRef } from "react";
import type { ChatSummary } from "../../bindings";
import { RowMenu, type RowMenuHandle, type RowMenuItem } from "../RowMenu";

/**
 * A chat in one of the sidebar's lists: its row, and at the row's end the dots that show under the
 * hand. A right-click opens what they open, as people expect of a list: "Chat options", or a menu
 * where the chat has one of its own.
 */
export function ChatEntry({
  chat,
  items,
  onOptions,
  children,
}: {
  readonly chat: ChatSummary;
  /** The chat's own menu, in place of its options. */
  readonly items?: readonly RowMenuItem[];
  readonly onOptions?: (chat: ChatSummary) => void;
  /** The row. */
  readonly children: ReactNode;
}) {
  const menu = useRef<RowMenuHandle>(null);
  const label = `Options for ${chat.title ?? "New chat"}`;
  return (
    <li
      className="chat-row-container"
      data-room=""
      onContextMenu={
        items || onOptions
          ? (event) => {
              event.preventDefault();
              if (items) menu.current?.open();
              else onOptions?.(chat);
            }
          : undefined
      }
    >
      {children}
      {items ? (
        <RowMenu
          label={label}
          items={items}
          size={24}
          className="chat-row-menu"
          testId="chat-row-menu"
          handle={menu}
        />
      ) : onOptions ? (
        <button
          type="button"
          className="g-button g-button-ghost g-button-icon g-button-24 chat-row-menu"
          aria-label={label}
          onClick={() => onOptions(chat)}
        >
          <Ellipsis size={14} />
        </button>
      ) : null}
    </li>
  );
}
