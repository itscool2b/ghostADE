import { LOGO_VIEWBOX, logoParts } from "@ghost/ui/graphite";
import type { CSSProperties } from "react";
import { Glyph } from "../home/Glyph";
import { pageMeta } from "../meta";
import { FREE_FOR_NOW } from "../remote-access";
import { Arrow, Page } from "../ui";
import { Part, Row, Ticks } from "./parts";

export const meta = () =>
  pageMeta({
    title: "Ghost Plus · More computers at once",
    description: FREE_FOR_NOW,
    path: "/plus",
  });

/** As many computers as there may be at once with Ghost Plus, and now, while it is free. */
const PLACES = 25;

const TIERS = [
  {
    id: "free",
    name: "Free",
    price: "$0",
    per: "",
    or: "",
    computers: 2,
  },
  {
    id: "plus",
    name: "Ghost Plus",
    price: "$5",
    per: "a month",
    or: "or $48 a year",
    computers: PLACES,
  },
] as const;

const [WIDE, HIGH] = LOGO_VIEWBOX;

/** A place for each of the twenty-five, and a ghost in as many as the plan has. */
function Places({ taken }: { taken: number }) {
  return (
    <div className="places">
      {Array.from({ length: PLACES }, (_, i) => (
        <svg
          // biome-ignore lint/suspicious/noArrayIndexKey: a ghost's place in a fixed grid is its identity
          key={i}
          className="place"
          data-open={i < taken ? undefined : ""}
          viewBox={`0 0 ${WIDE} ${HIGH}`}
          style={{ "--i": i } as CSSProperties}
          aria-hidden="true"
          focusable="false"
        >
          {i < taken ? <use href="#place" /> : <circle cx={WIDE / 2} cy={HIGH / 2} r="190" />}
        </svg>
      ))}
    </div>
  );
}

/** The public plan page also handles a cancelled checkout. No billing actions on the web. */
export default function Plus() {
  return (
    <Page wide title="Ghost Plus." lead={FREE_FOR_NOW}>
      <section className="plan-comparison" aria-labelledby="plus-plans">
        <div className="part-top">
          <h2 id="plus-plans">Compare upcoming plans</h2>
          <p>
            Today, a free Ghost account has room for 25 computers at once. Create it in the app. The
            desktop app stays free and needs no account.
          </p>
        </div>
        {/* The ghost of every place, once. */}
        <svg className="sprite" aria-hidden="true" focusable="false">
          <defs>
            <g id="place">
              {logoParts(true).map(([part, d]) => (
                <path key={part} className={`g-ghost-${part}`} d={d} />
              ))}
            </g>
          </defs>
        </svg>
        <div className="tiers">
          {TIERS.map((tier) => (
            <article className="tier" key={tier.id} data-plan={tier.id}>
              <h3>{tier.name}</h3>
              <p className="tier-price">
                <strong>{tier.price}</strong> {tier.per}
                {tier.or ? <span>{tier.or}</span> : null}
              </p>
              <Places taken={tier.computers} />
              <Ticks
                lines={[
                  `${tier.computers} computers at once`,
                  "Phones and bots never count",
                  "All of the desktop app",
                ]}
              />
            </article>
          ))}
        </div>
      </section>
      <Part
        id="plus-get"
        title="Upgrading in Ghost"
        lead={
          <a className="text-link" href="/download">
            Download Ghost <Arrow />
          </a>
        }
      >
        <ul className="page-rows">
          <Row mark={<Glyph name="up" />} title="Upgrade in the app">
            <p>
              Once plans start, you’ll be able to choose Upgrade in Settings under Remote access.
              Payment will open on Stripe’s page in your browser.
            </p>
          </Row>
          <Row mark={<Glyph name="replay" />} title="Renews until you cancel">
            <p>
              Subscriptions will renew until canceled. You’ll keep Ghost Plus until the end of the
              period you paid for.
            </p>
          </Row>
          <Row mark={<Glyph name="sliders" />} title="Manage it in one place">
            <p>
              Manage subscription in the same settings will open invoices, payment details and
              cancellation.
            </p>
          </Row>
        </ul>
      </Part>
      <Part id="plus-counted" title="What counts">
        <ul className="page-rows">
          <Row mark={<Glyph name="screen" />} title="Computers count">
            <p>
              Each computer you reach through remote access takes one place, however much is paired
              with it or linked to it.
            </p>
          </Row>
          <Row mark={<Glyph name="phone" />} title="Phones and bots never do">
            <p>Paired phones and browsers, linked bots and automations never count.</p>
          </Row>
          <Row mark={<Glyph name="pause" />} title="When it’s full">
            <p>
              A computer keeps its place while it’s off. To make room, sign out on it or remove it
              from your account. A computer without a place waits, and nothing on it is deleted.
            </p>
          </Row>
        </ul>
      </Part>
    </Page>
  );
}
