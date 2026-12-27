# onghost.dev

React Router 7 interface, always white, prerendered to static HTML. The Rust Worker in
`apps/web-worker` serves `build/client`. `entry.server.tsx` is build-time React rendering only;
the server output is removed by `ssr:false`. The app is local-only and needs no account, so the
site has no sign-in, account or sync pages: a Ghost account, which only remote access needs, is
made in the app, and its API is the Worker's ([accounts.md](../../docs/accounts.md)). Where
accounts are on, the Worker also serves the Ghost Plus pages (`/plus`, `/plus/done`). The one
page that talks to a service is `/remote`, which pairs a browser with a computer through the relay
in `apps/relay` ([remote-sessions.md](../../docs/remote-sessions.md)).

## Local checks

```powershell
corepack pnpm --filter @ghost/web typecheck
corepack pnpm --filter @ghost/web test
corepack pnpm --filter @ghost/web test:browser
corepack pnpm --filter @ghost/web test:release
corepack pnpm --filter @ghost/web dev
node apps/web/tests/remote-ui.mjs chromium webkit firefox
```

`test` builds the site and reads what was built (`tests/static.test.mjs`): the words, links and
pictures in the HTML, the colors of the app drawn on the page against the desktop's own, the
headers, and the size of it all against what the Worker may hold (16 MiB, 1,024 files).

`test:browser` opens the built site in owned headless Chromium, WebKit and Firefox and blocks
external requests. Its server answers as the Worker does, the styled page with status 404 for a
missing page. `tests/browser.mjs` runs twelve passes one after another, about five minutes in each
engine, as most of it is waiting for scenes to play. `pnpm --filter @ghost/web test:browser webkit
film` runs one engine, and one pass of it, by themselves; `webkit looks` and `webkit moves` run the
page as it stands and the page as it moves, the two steps CI gives each engine on a Mac. A new pass
goes into one of the two (`HALVES`). Install the engines once with `corepack pnpm --filter
@ghost/web exec playwright install chromium webkit firefox`. (Playwright's WebKit does not start on
Arch Linux, which lacks the Ubuntu libraries it is built against.)

| Pass | What it asks |
| --- | --- |
| `still` | the home page under reduced motion: whole, at rest, every choice working, and the look the owner has ruled on |
| `phone` | the same at 390 and 320px wide, at three dots to a pixel, by touch, with the menu's sheet |
| `pages` | every other page at 320px, with its forms, links and contents |
| `moving` | the opening, the agents' turn, the ghost that goes along and the crowd at the end |
| `stories` | every chapter and scene played to its end, chosen, and played again |
| `film` | the film's chapters, what holds it and what goes on, and every picture sharp at two dots to a pixel |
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

See [Website composition](../../docs/design/visual-language.md#website-composition). The site takes
its color, type, layout and corner scales from `app/styles/base.css`.
`.github/scripts/check-styles.mjs` holds the site's sheets to those scales and fails on blur, soft
shadows, eyebrows and raw colors outside `base.css`.

- **The ghost** is the one from `@ghost/ui`. On the home page `app/home/Thread.tsx` takes it from
  part to part, to the place each part keeps for it (`data-perch`). A few have a place of their
  own (`Sitter.tsx`), and the opening (`HeroGhost.tsx`) and the close (`Crowd.tsx`) a life of their
  own. `Roost.tsx` has it on the other pages. A living ghost is redrawn at every frame, so it
  stands in a plain box: as a child of a flex or a grid box it would lay out the page each time.
- **The scenes** are the app drawn in HTML and CSS, told as moments (`scene.tsx`) by the clock in
  `app/motion.ts`, which rests while nobody can see them. `Chapters.tsx` makes a part told in
  chapters out of them. The HTML holds each one at its end, which is also what stands under
  reduced motion and without scripts.
- **The film** (`Film.tsx`, `film-story.ts`) plays one working day in the app from the app's own
  pixels.

Keep text, controls and pictures of the app in the document.

Every picture of the app is the app as it renders, from public fixtures, in light, without loss and
never enlarged. From the repository root:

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

Without JavaScript the page is whole: every picture and every part's words are in the markup, and
the agents, the chapters, the handoff's choice of agent, the film's chapters, the questions and the
installers work natively, as radios and folds. The notices page is the site's own too, in its frame
like Privacy and Terms, the verified text prerendered from `virtual:third-party-notices`. The
changelog page is built from the repository's `CHANGELOG.md` by `scripts/changelog.ts`, by month,
each change linked to its pull request. Reduced motion holds everything in place. The Worker serves
the styled `/404` with status 404 for a missing page.

A link to a part the home page no longer has goes where that part went (`app/enhance.tsx`).

`public/robots.txt` points to `public/sitemap.xml`. The sitemap lists the home, download, changelog,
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

The installers stay unsigned at the owner's request ([docs/releases.md](../../docs/releases.md));
the download page lists each with its SHA-256 checksum and release notes. Unsigned package compilation and native installation
checks remain separate acceptance gates, including the supported ARM64 builds. Final operator identity, legal
contacts and legal review are required before a public release.
The pre-release legal pages explicitly state their draft status.
