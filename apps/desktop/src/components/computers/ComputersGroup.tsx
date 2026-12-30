import { StatusDot } from "@ghost/ui/graphite";
import { ChevronDown, Monitor } from "lucide-react";
import type { ReactNode } from "react";
import type { OtherComputer } from "../../bindings";
import { shortAgo } from "../../lib/chat/present";
import { isLost, needsYou, standing } from "../../lib/computers";
import "./computers.css";

/** How a computer stands, as short as a row's end: the dot of what needs you and how many, or red. */
function Mark({ computer, now }: { readonly computer: OtherComputer; readonly now: number }) {
  const { words } = standing(computer, now);
  const waits = needsYou(computer);
  if (waits)
    return (
      <span className="chat-nav-count">
        <StatusDot tone="volt" label={waits} />
        <span aria-hidden="true">{computer.waiting.length}</span>
      </span>
    );
  if (isLost(computer))
    return (
      <span className="chat-row-status">
        <StatusDot tone="red" label={words} />
      </span>
    );
  if (computer.state !== "away" && computer.state !== "asleep") return null;
  const age = computer.seen_at === null ? "" : shortAgo(computer.seen_at, now);
  return age ? (
    <span className="chat-row-time" aria-hidden="true">
      {age}
    </span>
  ) : null;
}

/**
 * The person's other computers in the sidebar, under the projects: a row each, which opens the Ghost
 * there in the place of a chat. There is no such group before the first one. A computer says how
 * many of its chats need you, or when it was last there.
 */
export function ComputersGroup({
  computers,
  open,
  folded,
  now,
  onFold,
  onOpen,
}: {
  readonly computers: readonly OtherComputer[];
  /** The one in the place of a chat, by id. */
  readonly open: string | null;
  readonly folded: boolean;
  /** The time the rows' ages are counted from. */
  readonly now: number;
  readonly onFold: () => void;
  readonly onOpen: (id: string) => void;
}): ReactNode {
  const needing = computers.filter((computer) => computer.waiting.length > 0).length;
  return (
    <section
      className="chat-computers"
      data-room=""
      aria-label="Computers"
      data-testid="computers-group"
    >
      <h2 className="chat-section-label">
        <button
          type="button"
          className="chat-section-toggle"
          data-testid="computers-fold"
          aria-expanded={!folded}
          onClick={onFold}
        >
          <span className="chat-section-title">Computers</span>
          <ChevronDown className="chat-section-chevron" size={12} aria-hidden="true" />
        </button>
        {folded && needing > 0 ? (
          <span className="chat-nav-count">
            <StatusDot tone="volt" label="A chat on another computer needs you" />
          </span>
        ) : null}
      </h2>
      {folded ? null : (
        <ul className="chat-chats">
          {computers.map((computer) => {
            const { id, name } = computer;
            const { words } = standing(computer, now);
            return (
              <li key={id} className="chat-row-container" data-room="">
                <button
                  type="button"
                  className="chat-row computer-row"
                  aria-current={id === open}
                  aria-description={words}
                  title={`${name}\n${words}`}
                  data-computer={id}
                  data-testid="computer-row"
                  onClick={(event) => {
                    // WebKit does not focus a clicked button; the page takes the keyboard from it.
                    event.currentTarget.focus();
                    onOpen(id);
                  }}
                >
                  <span className="chat-row-mark" aria-hidden="true">
                    <Monitor size={16} />
                  </span>
                  <span className="chat-row-title">{name}</span>
                  <Mark computer={computer} now={now} />
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

/** The most computers the folded sidebar holds: the chats here have the rest of its room. */
const RAIL_COMPUTERS = 3;

/** The computers the folded sidebar keeps in view: the open one, and those with something for you. */
export function railComputers(
  computers: readonly OtherComputer[],
  open: string | null,
): readonly OtherComputer[] {
  const first = computers.filter(({ id }) => id === open);
  const asking = computers.filter(({ id, waiting }) => id !== open && waiting.length > 0);
  const shown = new Set([...first, ...asking].slice(0, RAIL_COMPUTERS));
  return computers.filter((computer) => shown.has(computer));
}

/** One computer in the folded sidebar, as a chat stands there: its mark, and its name in the tip. */
export function RailComputer({
  computer,
  open,
  now,
  onOpen,
}: {
  readonly computer: OtherComputer;
  readonly open: boolean;
  readonly now: number;
  readonly onOpen: (id: string) => void;
}) {
  const { id, name } = computer;
  return (
    <button
      type="button"
      className="chat-rail-chat"
      aria-current={open}
      aria-label={`${name}, ${standing(computer, now).words}`}
      data-tip={name}
      data-computer={id}
      data-testid="rail-computer"
      onClick={(event) => {
        event.currentTarget.focus();
        onOpen(id);
      }}
    >
      <span className="chat-rail-mark" aria-hidden="true">
        <Monitor size={16} />
        {computer.waiting.length > 0 ? (
          <StatusDot tone="volt" />
        ) : isLost(computer) ? (
          <StatusDot tone="red" />
        ) : null}
      </span>
    </button>
  );
}
