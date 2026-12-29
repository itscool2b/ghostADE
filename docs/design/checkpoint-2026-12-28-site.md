# Ghost ADE website review, 28 December 2026

This review covers the one-page public site in `apps/web`. The product illustrations use
demonstration data. The phone example cannot run a command, pair a device or grant approval
on a computer.

## What changed

The [opening](../../apps/web/app/home/Hero.tsx) keeps Vercel’s composition. The
[feature keyboard](../../apps/web/app/home/FeatureBoard.tsx) assembles around the central
ghost. Each feature has a key, an illustration and a path to a related tool. The phone sits
on a light neutral stage with blue progress lines. The mobile tour names and numbers the
current chapter. Features remain searchable in seven groups.

One example carries through three sections. A second agent picks up a command menu plan,
Software Factory splits the work across three branches and the phone asks to run the shortcut
tests. The handoff and routing layouts follow Vercel’s Notion and Zapier examples. The Factory
diagram changes with the scroll, following The General Intelligence Company. Cash App informs
the assembly of the keyboard and the moving phone. Titan informs the interval between line
strokes. The [reference audit](reference-audit.md#the-website-28-december-2026) records the
source layouts.

## What to try

1. Open `/#subscriptions`. Choose Project memory and follow Next to Agent handoff. Use the arrows in the
   [handoff](../../apps/web/app/home/Agents.tsx) to change who continues the plan. Compare
   the request, reply and diff. Each combines a different pair of agents on the same project.
2. Scroll through [Software Factory](../../apps/web/app/home/FactoryStory.tsx) in both
   directions. Choose Assign, Build or Review directly. Open `/#routes` and `/#report` and
   check that the linked chapter stays selected.
3. On the [phone](../../apps/web/app/home/RemoteStory.tsx), try Allow once, Ask again and
   Reject for `pnpm test shortcuts`. Visit `/#pairing` and choose the assistant example.
4. Follow Take the tour to `/#tour`. Choose Search, the eighth chapter. It types “new chat”
   and opens the agent picker. The chapter retains its original `appearance` ID.
5. Use Browse by category to open the [directory](../../apps/web/app/home/Features.tsx). Each group
   links to the next, with a return to the keyboard after Preferences. Search for `worktree` at
   `/#features`, then try a phrase with no matches. Clear the search with Escape. Open
   `/#recovery` directly to reach Worktree recovery under Projects.
6. Open the privacy questions at `/#trust`. Choose Browse all changes at `/#changelog` to load
   the archive in place. The disclosure in `/#download` shows installer and release information
   when available, or system requirements alone.

## Local checks on the keyboard and phone

- The keyboard, feature picker and directory use the same 92 entries. Browser checks
  follow Next from project memory through all 92 entries and back. They compare each
  selected key, icon, related step and destination with the catalog, and check that
  exactly one connection remains on the board.
- In Chromium, WebKit and Firefox the key centers responded to hit tests from 320 to
  3840 pixels wide. On a 390 by 844 viewport, choosing Agent handoff by name selected
  the matching key. A separate Chromium check reached every key with arrow keys.
- The keyboard starts assembled with reduced motion. In motion the central ghost
  replays the assembly. Local browser checks exercised the phone's approval controls,
  the pairing link and the chapter replay on the neutral stage.

## Earlier checks on the diagram, before the feature keyboard

These checks used the development server at `http://127.0.0.1:1430/` with external requests
blocked. The [catalog](../../apps/web/app/feature-catalog.ts) has 92 entries across Agents
(14), Projects (13), Automation (13), Development (11), Testing and review (10), Remote access
(15) and Preferences (16). A source comparison found all 36 previous entry IDs and all seven
group IDs intact.

- At 1440 by 900 with reduced motion and a dark system preference, Chromium, Firefox and WebKit
  rendered the page on white. In each engine all nine map links selected the expected agent,
  and all seven workflow links opened the matching group. Searching for `worktree` returned
  five entries. An unmatched query showed the empty result. Escape restored all 92 rows.
  Arrow keys selected the three Factory chapters.
- At 1440 by 900 with motion enabled in Chromium, scrolling took the diagram from Assign to
  Build to Review, then back through Build to Assign. With JavaScript disabled the page
  contained all 92 rows. Opening Projects revealed its 13 entries and the Review radio worked.
- Visual checks covered the orbit around the central ghost in Chromium at 1280 by 810 and
  WebKit at 390 by 844. At the narrower width, the settled agent links occupied one row above
  the workflow list. Desktop checks also covered the overlapping plan and chat in Chromium at
  1260 by 810 and the routing diagram at 1250 by 830.
- In Chromium the links `/#recovery`, `/#routes` and `/#report` reached the Worktree recovery
  entry and the Build and Review chapters respectively. At 1200 by 780 with reduced motion,
  selecting Search in the tour showed New chat with the agent picker open.
- A ring around the ghost initially intercepted replay clicks. After the fix, activating
  the ghost replayed the orbit both from rest and during motion. These checks used a pointer
  in Chromium at 1280 by 810 and Firefox at 1440 by 900, and emulated touch in WebKit at
  390 by 844.

## Earlier evidence from the same day

The following checks predate the ecosystem map, revised demonstrations, searchable directory
and Search chapter. They describe the earlier six-card subscription design.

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

These records cover local browser behavior only.
For future changes, follow the [website rules](visual-language.md#website-composition).
