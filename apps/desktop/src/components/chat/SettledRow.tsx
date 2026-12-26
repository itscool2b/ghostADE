import { ChevronRight, type LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { useReveal } from "./useReveal";

/**
 * A request or a question that no longer waits, as one line among the steps around it: what became
 * of it, then what it was for. It opens to all that was asked.
 */
export function SettledRow({
  id,
  kind,
  icon: Icon,
  words,
  title,
  children,
}: {
  readonly id: string;
  readonly kind: "permission" | "question";
  readonly icon: LucideIcon;
  /** What became of it: the choice made, the answer given, or who closed it. */
  readonly words: string;
  readonly title: ReactNode;
  /** What was asked; `null` where its title says all of it. */
  readonly children: ReactNode;
}) {
  const { details, summary, reveal } = useReveal(`${kind}:${id}`, "settled");
  const line = (
    <>
      <span className="chat-gutter">
        {children ? (
          <ChevronRight className="chat-disclosure" size={12} aria-hidden="true" />
        ) : null}
      </span>
      <Icon className="chat-settled-icon" size={14} strokeWidth={1.5} aria-hidden="true" />
      <span className="chat-settled-words" data-testid={`${kind}-resolution`}>
        {words}
      </span>
      <span className="chat-settled-title" data-testid={`${kind}-title`}>
        {title}
      </span>
    </>
  );
  if (!children)
    return (
      <div className="chat-tool-head chat-settled-head" data-static="">
        {line}
      </div>
    );
  return (
    <details {...details}>
      <summary
        className="chat-tool-head chat-settled-head"
        data-testid={`${kind}-toggle`}
        {...summary}
      >
        {line}
      </summary>
      <div className="chat-reveal" {...reveal}>
        <div className="chat-reveal-clip">
          <div className="chat-tool-well">{children}</div>
        </div>
      </div>
    </details>
  );
}
