import { LOGO_SMALL_PATH, LOGO_VIEWBOX } from "@ghost/ui/graphite";
import type { CSSProperties } from "react";
import { pageMeta } from "../meta";
import { FREE_FOR_NOW } from "../remote-access";
import { Arrow, Page } from "../ui";

export const meta = () =>
  pageMeta({
    title: "Ghost Plus · More remote connections",
    description: FREE_FOR_NOW,
    path: "/plus",
  });

/** As many connections as there may be at once with Ghost Plus, and now, while it is free. */
const PLACES = 25;

/** A ghost for each of them. The hand on a plan shows how many that one has (pages.css). */
function Places() {
  return (
    <div className="places">
      {Array.from({ length: PLACES }, (_, i) => (
        <svg
          // biome-ignore lint/suspicious/noArrayIndexKey: a ghost's place in a fixed grid is its identity
          key={i}
          className="place"
          viewBox={`0 0 ${LOGO_VIEWBOX[0]} ${LOGO_VIEWBOX[1]}`}
          style={{ "--i": i } as CSSProperties}
          aria-hidden="true"
          focusable="false"
        >
          {i === 0 ? (
            <defs>
              <path id="place" fillRule="evenodd" d={LOGO_SMALL_PATH} />
            </defs>
          ) : null}
          <use href="#place" />
        </svg>
      ))}
    </div>
  );
}

/** The public plan page also handles a cancelled checkout. No billing actions on the web. */
export default function Plus() {
  return (
    <Page wide art={<Places />} title="Ghost Plus." lead={FREE_FOR_NOW}>
      <section className="prose prose-section plans" aria-labelledby="plus-plans">
        <h2 id="plus-plans">When the plans start</h2>
        <p>
          Right now, a free Ghost account gives you 25 connections at once. You make the account in
          the app. Ghost on your computer is free and needs no account.
        </p>
        <table>
          <caption className="sr-only">Remote access after the free period</caption>
          <thead>
            <tr>
              <td />
              <th scope="col" data-plan="free">
                Free
              </th>
              <th scope="col">Ghost Plus</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">Connections at once</th>
              <td data-plan="free">2</td>
              <td>{PLACES}</td>
            </tr>
            <tr>
              <th scope="row">Computers</th>
              <td data-plan="free">Up to 5</td>
              <td>Up to 5</td>
            </tr>
            <tr>
              <th scope="row">Ghost desktop app</th>
              <td data-plan="free">All of it</td>
              <td>All of it</td>
            </tr>
            <tr>
              <th scope="row">Price</th>
              <td data-plan="free">$0</td>
              <td>
                $5 a month <span>or $48 a year</span>
              </td>
            </tr>
          </tbody>
        </table>
      </section>
      <div className="prose-sections">
        <section className="prose prose-section" aria-labelledby="plus-get">
          <h2 id="plus-get">Getting it</h2>
          <p>
            Once plans start, you’ll be able to choose Upgrade in Settings under Remote access.
            Payment will open on Stripe’s page in your browser.
          </p>
          <p>
            Subscriptions will renew until cancelled. Manage subscription in the same settings will
            open invoices, payment details and cancellation. You’ll keep Ghost Plus until the end of
            the period you paid for.
          </p>
          <a className="text-link" href="/download">
            Download Ghost <Arrow />
          </a>
        </section>
        <section className="prose prose-section" aria-labelledby="plus-counted">
          <h2 id="plus-counted">What a connection is</h2>
          <p>
            A paired phone or browser, a linked assistant or an automation’s address counts as one
            connection. The limit covers all computers on your account. Removing a connection frees
            its place immediately.
          </p>
          <p>
            If you go over the limit, extra connections pause. They stay saved and work again when
            there’s room.
          </p>
        </section>
      </div>
    </Page>
  );
}
