import { AgentMark } from "@ghost/ui/graphite";
import type { ChatSummary } from "../../bindings";
import "../chat/terminal-chat.css";
import "./tour.css";

/**
 * What stands where Terminal would open while the tour shows the switch (ChatView's
 * `rehearsesView`): the agent's own interface is a program of its own, and the tour starts none.
 */
export function TerminalRehearsal({ chat }: { readonly chat: ChatSummary }) {
  return (
    <section
      className="terminal-chat terminal-rehearsal"
      aria-label={`${chat.agent_name} in the terminal`}
      data-testid="terminal-rehearsal"
    >
      <div className="terminal-chat-frame">
        <div className="terminal-rehearsal-words">
          <AgentMark agent={chat.agent_id} size={32} />
          <p>{chat.agent_name} opens here, in its own interface.</p>
          <p>The tour does not start it.</p>
        </div>
      </div>
    </section>
  );
}
