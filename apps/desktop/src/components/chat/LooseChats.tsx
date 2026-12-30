import { ChevronDown } from "lucide-react";
import type { ReactNode } from "react";

/**
 * The chats without a folder, over the projects: a heading that folds, and the same rows as a
 * project's, flush with the heading since no folder stands before them. It is there while there is
 * such a chat.
 */
export function LooseChats({
  open,
  onToggle,
  children,
}: {
  readonly open: boolean;
  readonly onToggle: () => void;
  /** Their rows. */
  readonly children: ReactNode;
}) {
  return (
    <section
      className="chat-project-section"
      data-room=""
      aria-label="Chats"
      data-testid="loose-chats"
    >
      <h2 className="chat-section-label">
        <button
          type="button"
          className="chat-section-toggle"
          data-testid="loose-fold"
          aria-expanded={open}
          onClick={onToggle}
        >
          <span className="chat-section-title">Chats</span>
          <ChevronDown className="chat-section-chevron" size={12} aria-hidden="true" />
        </button>
      </h2>
      {open ? <LooseList>{children}</LooseList> : null}
    </section>
  );
}

/** Their rows alone, where another heading stands over them: the archive's. */
export function LooseList({ children }: { readonly children: ReactNode }) {
  return (
    <ul className="chat-chats chat-loose" data-room="">
      {children}
    </ul>
  );
}
