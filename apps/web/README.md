# onghost.dev

React Router 7 prerenders the public site to static HTML. The Rust Worker in `apps/web-worker`
serves `build/client`. React uses `entry.server.tsx` during the build and `ssr:false` removes the
server output. Public pages follow the device's light or dark appearance through CSS and
media-specific browser colours, even without JavaScript.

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
| `still` | the opening, agent handoff, home page controls, feature groups and tour under reduced motion |
| `phone` | the same at 390 and 320px wide, at three dots to a pixel, by touch, with the menu's sheet |
| `pages` | other pages at 320px, including the feature groups, navigation, forms and links |
| `moving` | the animated ghost, agent selection and scroll entrances |
| `stories` | every chapter and scene played to its end, chosen, and played again |
| `film` | the agent links, tour playback at `/#tour`, controls and image resolution on `/features` |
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

- **The opening** in `app/home/Hero.tsx` places the download and tour beside the animated
  mark. Each of the six agent links selects an agent in the handoff demo. On narrow screens
  swipe the row to reach the remaining links.
- **The ecosystem keyboard** at `/#subscriptions` gives each feature in `app/feature-catalog.ts`
  a key. `home/ecosystem.ts` places related keys together. `FeatureBoard.tsx` assembles the
  keyboard and connects the selected feature to its next step. Follow the feature title to
  its description in the directory. On smaller screens the feature picker lists every key
  by name. Reduced motion starts with the finished keyboard.
- **Agent handoff** at `/#agents` puts the command menu plan behind the next agent’s chat.
  All nine choices continue the keyboard shortcut project. `app/home/Agents.tsx` renders the
  plan, conversation and code changes in the browser using demonstration data. It sends no prompt.
- **Software Factory** at `/#factory` divides the same project among Codex, Claude Code and
  Cursor. Scrolling moves through Assign, Build and Review when the diagram fits. A selection
  with a pointer, arrow key or direct link takes priority over scrolling.
- **Remote access** at `/#remote` loops through Approval, Pairing and Assistant while in view.
  The reader can pause, jump to a chapter or try either response to the shortcut test request.
  It shares `Chapters.tsx` and `scene.tsx` with Software Factory. Both show static scenes with
  reduced motion or without scripts. Native disclosures show the two approval outcomes.
- **The longer tour** at `/#tour` uses `ProductTour.tsx`, `Film.tsx` and `film-story.ts`
  to show a working day in eight chapters captured from Ghost. The last chapter shows Search,
  the New chat command and the agent picker. Its original `appearance` ID keeps old links working.
- **The feature guide** at `/#features` searches all 92 entries across seven groups. The
  illustrations lead to worktrees, project memory and background tasks. The full directory at
  `/#sections` works without scripts. Each group links to the next and the last returns to the keyboard.
- **Changes and downloads** at `/#changelog` and `/#download` use the release catalog. Expanding
  the archive loads the full history on demand. The original `/changelog` and `/download`
  routes still work, including when scripts are off.
- **The ghost** comes from `@ghost/ui`. The opening uses `HeroGhost.tsx` for the pointer and
  keyboard interaction. The product tour uses `Thread.tsx` to move the ghost between
  `data-perch` positions. Other pages use `Roost.tsx`.

Edit the groups, descriptions and links in `app/feature-catalog.ts`. The home page and
`/features` use the same rows from `app/feature-groups.tsx`. Keep the names of tools linked
from other parts of the site in `app/feature-names.ts`. Use `directoryId` for home page links
because `#agents`, `#remote` and `#pairing` already belong to demonstrations. Search matches
words in group names, headings, titles and descriptions. Escape restores the full directory.

Use public fixtures to capture the app in light mode. Keep the images lossless and never enlarge
them. Run the following commands from the repository root.

```powershell
node apps/web/scripts/product-images.mjs
node apps/web/scripts/readme-images.mjs
```

The first command captures the tour (`--only film`, `scripts/film.mjs`) and the link cards
(`--only og`, `scripts/opening.mjs`). The second captures images for the repository README.
The link cards render without a desktop preview. For the tour and README, the scripts start
the desktop preview on port 1427 or use an existing one with `--server http://127.0.0.1:1427`.
Use `--out <folder>` to inspect captures separately. The tour script compares every frame
with the full desktop window and fails if any pixels differ.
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

In development, installer links go directly to the release catalog’s GitHub URLs because
Vite runs without the Worker. Built pages use the Worker’s `/get/` routes.

The download page lists the release notes and each installer’s SHA-256 checksum. Its installation
instructions follow the release catalog’s `windows_signed`, `macos_notarized` and `publisher_signed`
flags. The separate `signed` flag describes updates. Native installation checks remain a separate
release gate, including the supported ARM64 builds.
