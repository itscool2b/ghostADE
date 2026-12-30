import { BotMark } from "@ghost/ui/bot-mark";
import { ASSISTANTS, type BotId } from "@ghost/ui/graphite";
import { Glyph } from "../home/Glyph";
import { pageMeta } from "../meta";
import { Page } from "../ui";
import { Part, Row } from "./parts";

export const meta = () =>
  pageMeta({
    title: "Link a bot · Ghost",
    description:
      "Connect an assistant to the coding agents on your computer. Choose projects and permissions, then follow the work in Ghost.",
    path: "/bots",
  });

const steps: Record<BotId, string> = {
  grok: "Send the card’s message to Grok Bot. Follow the sign-in for the Ghost connector, then return to Ghost.",
  muse: "Paste the message into Muse and follow the sign-in for the custom connector.",
  instinct: "Send the message in Instinct. Confirm the server named Ghost when it opens sign-in.",
  hermes:
    "On this computer, use the local helper shown on the card. Run /reload mcp in Hermes. For another computer, use the sign-in link instead.",
  openclaw:
    "Use the helper when OpenClaw runs here. On another computer, send the message and follow the sign-in link it returns.",
  poke: "Open Poke from the card and add the server address Ghost gives you.",
  dots: "Open the connector page from the card. Use the address on the card to add Ghost.",
  claude: "Open Claude’s connectors from the card and add Ghost as a custom connector.",
};
export default function Bots() {
  return (
    <Page
      wide
      title="Link a bot."
      lead="Ask your assistant to start a task on your computer. Follow the work in the same chat in Ghost."
    >
      <Part
        id="start"
        title="Make the connection."
        lead={
          <img
            className="guide-dialog"
            src="/product/link-a-bot.png"
            width="440"
            height="559"
            alt="The Link Grok Bot card with the instructions and the Copy and open button."
          />
        }
      >
        <ul className="page-rows">
          <Row mark={<Glyph name="plus" />} title="Choose your bot">
            In Ghost, open Settings, then Remote access and Bots. Pick your assistant. If you use
            another MCP client, select Another.
          </Row>
          <Row mark={<Glyph name="compose" />} title="Send the message">
            Use the button on the card. Paste the instructions into your assistant or follow the
            setup steps it opens. Use the address from your own card.
          </Row>
          <Row mark={<Glyph name="shield" />} title="Review access">
            For a remote connection, check who is signing in and approve the request on your
            computer. For a local helper, review the permissions before copying its setup command.
          </Row>
          <Row mark={<Glyph name="check" />} title="Try a request">
            “Which chats need me?” works with read access. To start work, allow chats in the
            project, then try “Find the cause of the failing login test and show me your plan.”
          </Row>
        </ul>
      </Part>
      <Part
        id="assistants"
        title="Your assistant."
        lead={
          <p>
            Use the method on the card. Only give a local helper command to a program you trust on
            that computer.
          </p>
        }
      >
        <ul className="page-rows">
          {ASSISTANTS.map((bot) => (
            <Row
              key={bot.id}
              id={bot.id}
              mark={<BotMark bot={bot.id} size={20} lazy />}
              title={bot.name}
            >
              {steps[bot.id]}
            </Row>
          ))}
        </ul>
      </Part>
      <Part
        id="permissions"
        title="What it can do."
        lead={
          <p>
            Keep Ghost running while the bot works. Your bot’s provider can receive what the bot
            reads.
          </p>
        }
      >
        <ul className="page-rows">
          <Row mark={<Glyph name="folder" />} title="Choose projects">
            Start with one project and read access. Set a daily limit before allowing the bot to
            start chats and send messages.
          </Row>
          <Row mark={<Glyph name="stop" />} title="Change direction">
            With chat access, ask the bot to steer a running turn, queue a follow-up or stop the
            work. Available controls depend on the agent.
          </Row>
          <Row mark={<Glyph name="shield" />} title="Keep approval with you">
            Leave approvals and publishing off unless you want the bot to take those actions. A bot
            with permission to run an agent can change files through that agent.
          </Row>
          <Row mark={<Glyph name="pause" />} title="Take back access">
            Open the bot in Settings to see its activity, pause the link or remove it. Stop any work
            already underway separately.
          </Row>
        </ul>
      </Part>
    </Page>
  );
}
