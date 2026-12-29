# Ghost ADE website review, 28 December 2026

This review covers the one-page public site in `apps/web`. The product illustrations use
demonstration data. The phone example cannot run a command, pair a device or grant approval
on a computer.

## What changed

The [opening](../../apps/web/app/home/Hero.tsx) keeps the Vercel composition. The main actions,
agent links and changelog link now lead to sections in the same document. Subscriptions and
remote access use Cash App’s arrangement of a central object between the heading and short copy.
The General Intelligence Company informs the explanation beside the routing diagram. Titan
contributes the brief interval between related strokes. The [reference audit](reference-audit.md#the-website-28-december-2026)
records the measurements and source layouts.

## What to try

1. Activate the ghost and follow an agent link. Visit [Subscriptions](../../apps/web/app/home/Plans.tsx)
   and choose among the six illustrated plans. Follow the selected agent to the desktop example,
   then use the arrow keys to switch among all nine agents.
2. Choose the assignment, branches and reports under [Software Factory](../../apps/web/app/home/FactoryStory.tsx).
   Follow the keyboard shortcuts, menu hints and tests. Replay a step or open `/#routes` and
   `/#report` directly.
3. Scroll through the [phone](../../apps/web/app/home/RemoteStory.tsx) in both directions. Try
   Allow once, Ask again and Reject for `pnpm test shortcuts`. Open `/#pairing` and choose the
   assistant example. The demo waits for a decision.
4. Use Take the tour to reach `/#tour`. Choose a chapter. In Explore Ghost, follow one of the
   illustrations or open All features at `/#sections`. Each tool has a link to its own row.
5. Open the privacy questions at `/#trust`. Choose Browse all changes at `/#changelog` to
   load the archive in place. In `/#download`, open the installer and release information.
   Without an active release the disclosure shows system requirements.

## Local browser evidence

- At 1440 by 900 in Chromium, the opening title aligned with the 24px gutter. The ghost centered
  at x720, the right column began near x1060 and the six agent links centered at y838. At 390
  by 844 the ghost appeared above the heading and the links occupied a horizontally scrolling row.
- A local Chromium check stepped through six subscription choices and inspected the inline tour.
  The feature directory contained 36 rows in seven groups. Opening the changelog loaded the month
  list. Opening the installer disclosure exposed six download links in the local release catalog.
  The check did not download or install files.
- In Chromium the phone entered cropped, held its place below the header, then left as the cobalt
  field narrowed. Checks included a 960 by 640 laptop and a 320px phone. At desktop width the
  Approval, Pairing and Assistant controls each measured 44px tall.
- Playwright checks exercised the Factory and phone controls in Chromium, Firefox and WebKit.
  The checks included reduced motion on desktop and mobile and a separate page without scripts.
  WebKit also exercised playback, replay, chapter links and both approval outcomes. A scoped
  Chromium accessibility check reported no axe violations in the phone section.
- All 12 browser checks passed in each of Chromium, Firefox and WebKit on the local site build.
  The size checks covered 320 through 3840 CSS pixels. Chromium also swiped the subscription
  card both ways with emulated touch input. At 568 by 320 the card and its description fit
  side by side. The offline release fixture verified six installer links, checksums and notes
  without JavaScript in Chromium and WebKit.

This is local browser evidence. It does not establish native app behavior or a published release.
For future changes, follow the [website rules](visual-language.md#website-composition).
