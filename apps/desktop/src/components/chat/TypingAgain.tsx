import { type ComponentProps, useLayoutEffect, useRef } from "react";
import { askForTyping, takeTyping } from "../../lib/typing";

/**
 * A button that asks for a message box, or a terminal, where none could come: Retry, Start again.
 * The keyboard that waited for one is on it meanwhile, and goes on to what comes (lib/typing.ts).
 */
export function TypingAgain({
  onClick,
  ...button
}: Omit<ComponentProps<"button">, "ref" | "type">) {
  const here = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (here.current) takeTyping(here.current);
  }, []);
  return (
    <button
      {...button}
      ref={here}
      type="button"
      data-typing-again=""
      onClick={(event) => {
        askForTyping();
        onClick?.(event);
      }}
    />
  );
}
