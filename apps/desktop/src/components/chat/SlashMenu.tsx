import { useLayoutEffect, useRef } from "react";
import type { SlashCommand } from "../../bindings";

/** The commands the agent offers, filtered by what follows the `/`; choosing one inserts it. */
export function SlashMenu({
  id,
  commands,
  active,
  onChoose,
}: {
  readonly id: string;
  readonly commands: readonly SlashCommand[];
  /** The highlighted entry, moved with the arrow keys. */
  readonly active: number;
  readonly onChoose: (command: SlashCommand) => void;
}) {
  const menu = useRef<HTMLUListElement>(null);
  useLayoutEffect(() => {
    const row = menu.current?.children[active];
    if (row) row.scrollIntoView?.({ block: "nearest" });
  }, [active]);
  if (commands.length === 0) return null;
  return (
    <ul
      ref={menu}
      id={id}
      className="chat-slash"
      aria-label="Slash commands"
      data-testid="slash-menu"
    >
      {commands.map((command, index) => (
        <li
          key={
            "prompt" in command ? `saved:${(command.prompt as { id: string }).id}` : command.name
          }
        >
          <button
            type="button"
            data-testid="slash-command"
            data-test-name={command.name}
            data-active={index === active}
            aria-current={index === active ? "true" : undefined}
            // The textarea keeps the focus, so typing goes on while the menu is open.
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => onChoose(command)}
          >
            <span>/{command.name}</span>
            <span className="ui-muted">{command.description}</span>
          </button>
        </li>
      ))}
    </ul>
  );
}
