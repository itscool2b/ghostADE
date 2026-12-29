# Ghost ADE website review, 28 December 2026

This review covers the public home page in `apps/web`. The drawings and product captures use
demonstration data. The site cannot run the illustrated command, pair a device or grant approval
on a computer.

## What changed

The [opening](../../apps/web/app/home/Hero.tsx) puts the title and actions to the left of the
animated ghost and three short lines of copy to its right. The agent marks below lead to the
first product example. The full tour remains available at `/features#tour`.

The [reference audit](reference-audit.md#the-website-28-december-2026) records the order of the
sources and the measurements. Vercel sets the page grid and control sizes. Cash App supplies
the arrangement and motion of the phone. The General Intelligence Company informs the sequence
beside the routing diagram. Titan contributes a short interval between related strokes.

## What to try

1. Activate the ghost, follow a mark below it, then use the arrow keys to choose among all nine
   agents. Check that the task, capture and sign-in guidance belong to the same agent.
2. Choose a goal, routing and reports under [Software Factory](../../apps/web/app/home/FactoryStory.tsx).
   The diagram follows shortcut keys, menu hints and tests. Replay a step or open `/#routes`
   and `/#report` directly.
3. Scroll through the [phone](../../apps/web/app/home/RemoteStory.tsx) in both directions. Try
   Allow once, Ask again and Reject for `pnpm test shortcuts`. Open `/#pairing` and choose the
   assistant example. The demo should wait for a decision.
4. Follow one of the three illustrated examples in Explore Ghost. Open the Tool index to find
   the other links. The full feature guide groups the catalogue by job.
5. Open the privacy questions at `/#trust`, then check Download and All installers at the end of
   the page. With no active release, the primary action points to the download page.

## Local browser evidence

- At 1440 by 900 in Chromium, the opening title aligned with the 24px gutter. The ghost was
  centered at x720, the right column began near x1060 and the six agent links centered at y838.
  At 390 by 844 the ghost moved above the heading and the agent links fit a single swipeable row.
- Visual checks included the three routing diagrams, the centered phone, the agent chooser,
  the feature illustrations, the grouped questions and the download section. At 960 by 640
  the phone fit below the navigation. A scroll check in Chromium confirmed the handset’s
  position held steady through the middle of the field and released at the far edge.
- Local Playwright checks exercised the Factory and phone controls in Chromium and Firefox
  on desktop and mobile, including reduced motion and a separate page with JavaScript disabled.
  WebKit checks exercised playback, replay, chapter links and both approval outcomes. The
  repository’s stylesheet checks passed.
- All twelve browser passes ran successfully in each of Chromium, WebKit and Firefox.
  The layout checks covered widths from 320 to 3840px, landscape safe areas and high-density
  displays. A keyboard check followed the Codex link into the picker and returned with Back.
- The local server’s six installer destinations on both the homepage and download page
  matched the release catalog. The offline fixture also checked the built download links
  and release notes in Chromium and WebKit with JavaScript disabled.

This is browser evidence for a local preview. It does not establish native app behavior or a
published release. For future changes, follow the [website rules](visual-language.md#website-composition).
