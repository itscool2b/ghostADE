import { prefersReducedMotion } from "@ghost/ui";
import {
  type AnimationEvent,
  type MouseEvent,
  type SyntheticEvent,
  useEffect,
  useState,
} from "react";
import { useDisclosure } from "./DisclosureMemory";

/** Each a little longer than its glide (--g-dur-glide 240ms, --g-dur-panel 180ms). */
const OPEN_MS = 300;
const CLOSE_MS = 240;

/**
 * A row of the transcript that opens in place: what its details element, its summary and the
 * `chat-reveal` around its content take, so the content glides open and shut (chat.css) and stays
 * open while its row is out of the virtual list.
 */
export function useReveal(key: string, phase: string) {
  const [expanded, setExpanded] = useDisclosure(key, phase, false);
  const [moving, setMoving] = useState<"open" | "close" | null>(null);
  useEffect(() => {
    if (moving === null) return;
    const timer = setTimeout(() => setMoving(null), moving === "open" ? OPEN_MS : CLOSE_MS);
    return () => clearTimeout(timer);
  }, [moving]);
  const open = expanded || moving === "close";
  return {
    open,
    details: {
      "data-reveal": moving ?? undefined,
      open,
      onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => {
        // The page itself may open a closed row (find in page); follow it.
        if (moving === null && event.currentTarget.open !== open)
          setExpanded(event.currentTarget.open);
      },
    },
    summary: {
      // A summary is its details element's own button; its click is taken over only so the content
      // can glide shut before the details close.
      onClick: (event: MouseEvent) => {
        event.preventDefault();
        setExpanded(!expanded);
        if (!prefersReducedMotion()) setMoving(expanded ? "close" : "open");
      },
    },
    reveal: {
      onAnimationEnd: (event: AnimationEvent) => {
        if (event.target === event.currentTarget) setMoving(null);
      },
    },
  };
}
