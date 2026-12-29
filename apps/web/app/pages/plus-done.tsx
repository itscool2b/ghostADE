import { Ghost, type GhostHandle } from "@ghost/ui/graphite";
import { useEffect, useRef } from "react";
import { Glyph } from "../home/Glyph";
import { Arrow, Page } from "../ui";
import { Part, Row } from "./parts";

export const meta = () => [
  { title: "Thank you · Ghost Plus" },
  { name: "robots", content: "noindex, nofollow" },
];

const NEXT = [
  {
    icon: "check",
    title: "In Ghost",
    text: "Remote access is free for now. If you complete a checkout when plans start, Ghost will pick up the change automatically.",
  },
  {
    icon: "file",
    title: "Your receipt",
    text: "Stripe will send a receipt to the email address you use at checkout.",
  },
  {
    icon: "sliders",
    title: "Changing or canceling",
    text: "Manage subscription, on the same page of Settings, will open your invoices, your card and Cancel.",
  },
] as const;

/**
 * Where Stripe's Checkout comes back to after a payment. It knows nothing about who paid: the
 * site has no sign-in, and the app learns the new limit by itself. Served only where accounts
 * are on (`apps/web-worker/src/lib.rs`).
 */
export default function PlusDone() {
  const ghost = useRef<GhostHandle>(null);
  useEffect(() => {
    let gone = false;
    const glad = setTimeout(async () => {
      await ghost.current?.twirl();
      if (!gone) ghost.current?.cheer();
    }, 500);
    return () => {
      gone = true;
      clearTimeout(glad);
    };
  }, []);
  return (
    <Page
      wide
      art={<Ghost ref={ghost} look />}
      title="Thank you."
      tone="Now go back to Ghost."
      lead="You can close this tab. Check Settings under Remote access in Ghost for your current plan."
    >
      <Part
        id="done-next"
        title="What happens next"
        lead={
          <a className="text-link" href="/plus">
            About Ghost Plus <Arrow />
          </a>
        }
      >
        <ul className="page-rows">
          {NEXT.map(({ icon, title, text }) => (
            <Row key={title} title={title} mark={<Glyph name={icon} />}>
              <p>{text}</p>
            </Row>
          ))}
        </ul>
      </Part>
    </Page>
  );
}
