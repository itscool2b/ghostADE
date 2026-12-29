# onghost.dev

React Router 7 prerenders the public site to static HTML. The Rust Worker in `apps/web-worker`
serves `build/client`. React uses `entry.server.tsx` during the build and `ssr:false` removes the
server output. The public pages stay white in both system appearances.

Local projects need no Ghost account. To use remote access, create an account in the app.
The Worker hosts the [accounts API](../../docs/accounts.md) and serves the Ghost Plus pages
(`/plus`, `/plus/done`) where accounts are enabled. The [remote client](../../docs/remote-sessions.md)
at `/remote` pairs a browser with a computer through the relay in `apps/relay`.

## Local checks

```powershell
corepack pnpm --filter @ghost/web typecheck
corepack pnpm --filter @ghost/web test
corepack pnpm --filter @ghost/web test:browser
corepack pnpm --filter @ghost/web test:release
corepack pnpm --filter @ghost/web dev
node apps/web/tests/remote-ui.mjs chromium webkit firefox
```

`test` builds the site and runs the static, remote and admin tests. `tests/static.test.mjs` checks
the prerendered text, links, pictures and headers. It also compares the illustrated app’s colors
with the desktop tokens and enforces the Worker limits of 16 MiB and 1,024 files.

`test:browser` opens the built site in owned headless Chromium, WebKit and Firefox and blocks
external requests. Like the Worker, its local server returns the styled 404 for a missing page.
`tests/browser.mjs` runs twelve passes in sequence. Use `corepack pnpm --filter @ghost/web
test:browser webkit film` for one pass in one engine. The arguments `webkit looks` and `webkit moves`
select the two groups CI runs on macOS. Add any new pass to one of those groups (`HALVES`).
Install the engines once with `corepack pnpm --filter
@ghost/web exec playwright install chromium webkit firefox`. (Playwright's WebKit does not start on
Arch Linux, which lacks the Ubuntu libraries it is built against.)

| Pass | What it asks |
| --- | --- |
| `still` | the four walkthrough steps, home page controls, feature groups and tour under reduced motion |
| `phone` | the same at 390 and 320px wide, at three dots to a pixel, by touch, with the menu's sheet |
| `pages` | other pages at 320px, including the feature groups, navigation, forms and links |
| `moving` | choosing an agent and following the ghost from the opening to the download section |
| `stories` | every chapter and scene played to its end, chosen, and played again |
| `film` | scrolling through the opening in both directions, then playback, controls and image resolution at `/features#tour` |
| `sizes` | the moving page from 2560 to 320px wide, what goes on out of sight, and motion turned off midway |
| `windows` | every page in every window, from 320 to 3840px wide, phones lying down and low laptops too, with a finger and with a mouse: nothing wider than the window, cut, over something else, covered or too small to touch |
| `glide` | a glide to a part, and a page that opens in its middle |
| `waking` | the page while its scripts are held back, for a visitor on each system and on a phone: what it names and where it stands is the same once they have come |
| `others` | the ghosts on the other pages, one filled button on each, and links to parts that have moved |
| `scriptless` | the site without JavaScript |

What a pass asks of one part stands in a module of its own: `agents.mjs`, `film.mjs`, `ghost.mjs`,
`stories.mjs`, `pages.mjs` for the other pages, `fits.mjs` for what does not fit its window,
`look.mjs` for what the owner has ruled about how the page looks, and `page.mjs` for asking until
the answer is yes. A check waits for what it needs, never for a time, and any error in the console
fails it, a failed hydration's too. Axe reads every page. A pass that fails leaves a picture of each
page it had open in `target/web-checks`. Chromium and Firefox verify native Tab order; Windows
WebKit lacks the OS full-keyboard-access setting, so that harness focuses the skip link itself and
verifies keyboard activation. Real Safari is no part of the suite. On 24 and 25 December 2026 the built
site was walked through in it on GitHub's Macs, at five sizes and under reduced motion, and in the
iPhone simulators of iOS 26 and 27 ("macOS" in
[developing-in-ghost.md](../../docs/developing-in-ghost.md) says how).

`test:release` builds the site with an invented release and checks the download page made from it.
`tests/remote-ui.mjs` works the remote page in Chromium and WebKit, or in the engines you name, in
several themes, on a development server of its own. It fills in a whole form on three phones, by touch
and by the keys; what happens on the computer meanwhile it plays through `window.remoteFixture`, which
`app/remote/fixture.ts` puts there. CI runs it with the desktop's fixtures on macOS, and in Firefox on
Linux.

React Router 7.18.5 supports TypeScript through version 6 in its peer contract, so this package pins
TypeScript 6.0.3 locally. The desktop/workspace compiler remains unchanged. The website uses the
shared semantic tokens from `@ghost/ui` and its typeface, Timeless Sans; Geist stands in for the
scripts Timeless Sans does not have, and its mono sets the code in the drawn app.

## Design and pictures

See [Website composition](../../docs/design/visual-language.md#website-composition) and the
[reference audit](../../docs/design/reference-audit.md#the-website-28-december-2026). The site
takes its color, type, layout and corner scales from `app/styles/base.css`.
`.github/scripts/check-styles.mjs` holds the site's sheets to those scales and fails on blur, soft
shadows, eyebrows and raw colors outside `base.css`.

- **The opening** follows a change in Cadence through annotation, handoff, tests and review.
  `app/home/Hero.tsx` selects the step in `AppWindow.tsx` with native radios. On larger screens
  the window holds its position as scrolling changes the selection. Readers can also choose a
  step directly, including on small screens, with reduced motion and without JavaScript.
- **The agent list** in `Agents.tsx` pairs each radio with a picture of that agent in Ghost.
  Selection stays with the reader. Wide and portrait captures keep the chat legible.
- **Software Factory and remote access** use `Chapters.tsx` and `scene.tsx`. Their clock in
  `app/motion.ts` pauses offscreen. Without scripts or with reduced motion, each chapter shows
  its result. The phone demo also uses native disclosures for both outcomes without scripts.
- **The feature guide** shares labels and anchor IDs in `app/feature-names.ts`. The illustrated
  shortcuts in `app/home/Features.tsx` link straight to rows in `app/pages/features.tsx`.
  The guide and changelog share the section navigation in `app/pages/rail.tsx`.
- **The longer tour** at `/features#tour` uses `ProductTour.tsx`, `Film.tsx` and `film-story.ts`
  to show a working day in eight chapters captured from Ghost.
- **The ghost** comes from `@ghost/ui`. `HeroGhost.tsx` handles the opening and `Thread.tsx`
  moves the ghost between `data-perch` positions. `Sitter.tsx` keeps a single ghost beside the
  final download action. Other pages use `Roost.tsx`. Wrap the animated ghost in a plain box to
  keep each redraw from triggering layout in a flex or grid container.

Use public fixtures to capture the app in light mode. Keep the images lossless and never enlarge
them. Run the following commands from the repository root.

```powershell
node apps/web/scripts/product-images.mjs
node apps/web/scripts/readme-images.mjs
```

The first takes the film (`--only film`, `scripts/film.mjs`), the windows of the nine agents
(`--only agents`) and the link cards (`--only og`, `scripts/opening.mjs`); the second the pictures of
the repository's README. Both start the desktop preview on port 1427 or take
`--server http://127.0.0.1:1427`, and `--out <folder>` writes elsewhere, to look first. The script
compares every moment of the film with the whole window, dot for dot, and fails where they differ.
No agent runs and nothing is sent. Take the pictures again whenever the app changes a pictured
state ([developing-in-ghost.md](../../docs/developing-in-ghost.md), "The website"). Keep the
desktop, browser client and native iPhone app distinct.

`scripts/site-images.ts` serves the favicons and home-screen icons; `packages/ui/scripts/icon.mts`
draws them, as it draws the app's.

Run `pnpm --filter @ghost/web dev` on port 1429 for the remote page's fixture (`/remote?fixture`).

Keep public text and pictures in the HTML. Radios and disclosures keep the walkthrough, agents,
chapters, questions and installers usable without JavaScript. The notices page prerenders verified
text from `virtual:third-party-notices`. The changelog uses `scripts/changelog.ts` to group the
repository’s `CHANGELOG.md` by month and link each change to its pull request.

A link to a part the home page no longer has goes where that part went (`app/enhance.tsx`).

`public/robots.txt` points to `public/sitemap.xml`. The sitemap lists the home, features, download, changelog,
privacy, terms and third-party notices pages. These pages and the public Ghost Plus plan page
(`/plus`) use `pageMeta` for their canonical URLs and link previews. `/plus` is indexable but stays
out of the sitemap because the Worker serves it only where accounts are on and no page served
everywhere links to it. The confirmation page after payment (`/plus/done`), `/remote`, `/admin` and
`/404` carry `noindex` in both the HTML and response headers.

## Deployment prerequisites

The assets-only `wrangler.toml` remains available. The separate [Rust website Worker](../web-worker/README.md)
embeds the same public build for ordinary code deployment without an Assets upload. It is deployed
at [onghost.dev](https://onghost.dev) and [preview.onghost.dev](https://preview.onghost.dev).
Installers are published by the `Publish` workflow, started once a piece of work is finished
([docs/releases.md](../../docs/releases.md)); the home and download pages read them from
`app/release-catalog.json`. Production styling deploys automatically from main after merge through Cloudflare Workers Builds;
verify the deployment against the merged commit. Deploy only one website implementation per route
and rebuild from the final integrated source. The generated `_headers` supplies a hash-based CSP
for all prerendered inline script blocks, including the home page's JSON-LD. Rebuild headers
whenever HTML changes. No third-party script or frame origin is permitted; the only other origin
the pages may connect to is the relay's WebSocket on the site's own hosts.

The download page lists the release notes and each installer’s SHA-256 checksum. Its installation
instructions follow the release catalog’s `windows_signed`, `macos_notarized` and `publisher_signed`
flags. The separate `signed` flag describes updates. Native installation checks remain a separate
release gate, including the supported ARM64 builds.
