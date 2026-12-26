import type { ComponentProps } from "react";
import { askForTyping } from "../../lib/typing";

/**
 * A button that asks for a chat's message box, or its terminal, where none could come: Retry, Start
 * again. Whoever was on the way to one presses it with Enter (TypingAhead.tsx), and whoever presses
 * it goes on in what comes.
 */
export function TypingAgain({
  chat,
  terminal = false,
  onClick,
  ...button
}: Omit<ComponentProps<"button">, "type"> & {
  readonly chat: string | undefined;
  /** It asks for the chat's terminal. */
  readonly terminal?: boolean;
}) {
  return (
    <button
      {...button}
      type="button"
      data-typing-again={chat}
      onClick={(event) => {
        if (chat !== undefined) askForTyping(chat, terminal);
        onClick?.(event);
      }}
    />
  );
}
