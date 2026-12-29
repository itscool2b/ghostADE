# Ghost ADE website review, 28 December 2026

The redesign covers the public website in `apps/web`. The desktop, mobile app, remote client, admin tools and legal copy are unchanged. This is a local browser review with public demonstration data. The examples do not run agents or grant permissions.

## What to try

1. On the [home page](../../apps/web/app/pages/home.tsx), follow the change to Cadence’s Download button. Scroll forwards and backwards or select Annotate, Hand off, Test and Review. The window holds its position at 980px wide and 740px high or above when motion is enabled. The four steps are also available with the arrow keys, with reduced motion and without scripts.
2. Choose any of the nine agents, then follow the same work through Software Factory. The active chapter stays selected. In the phone, try both outcomes of the approval request.
3. Choose one of the sixteen shortcuts under Inside Ghost. The [feature guide](../../apps/web/app/pages/features.tsx) groups 36 capabilities in seven sections. The eight-chapter tour at `/features#tour` is separate from the short walkthrough.
4. Review the three privacy illustrations and use the questions with a keyboard. Check the platform action and the full installer list at the foot of the page. A local checkout without an active release points to the download page.

## Browser evidence

- The local website tests cover public HTML, metadata, headers, sitemap, legal markers, image resolution, download links, and the existing remote and admin behavior. Type checking, Biome on changed source files and the repository style checks also passed.
- The Playwright checks exercised Chromium, Firefox and WebKit across widths from 320 to 3840px. Coverage includes phones in both orientations, touch, keyboard navigation, low laptop windows, larger displays, reduced motion, delayed scripts and disabled scripts. The suites also run accessibility checks on key pages and states.
- Visual review included the desktop walkthrough, a 1024 by 768 laptop, narrow phones, the phone approval, the feature guide, the tour and the final download section. In forced colors the selected walkthrough step has an underline and keyboard focus has a separate outline.
- The offline release fixture supplied six synthetic downloads. Chromium and WebKit checked the links and checksums with JavaScript disabled. The verifier rejected a modified fixture. No release was published.

See [the reference audit](reference-audit.md#the-website-28-december-2026) for the design sources and [the visual language](visual-language.md#website-composition) for the current site rules.
