import { Clock } from "lucide-react";
import { goesOnWords } from "../../lib/chat/goesOn";

/**
 * A chat that a usage limit stopped and that goes on by itself, at the end of its row: a clock, and
 * when as its name. It stands where a failed chat's dot would: this one asks for nothing.
 */
export function GoesOnMark({ at, now }: { readonly at: number; readonly now?: number }) {
  return (
    <Clock
      className="chat-goes-on"
      size={12}
      role="img"
      aria-label={goesOnWords(at, now)}
      data-testid="goes-on-mark"
    />
  );
}
