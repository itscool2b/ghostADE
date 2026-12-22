# Ghost website review, 22 December 2026

How the website’s changes of 22 December were asked for, made and checked. What the site is now: [visual-language.md](visual-language.md#website-composition). The page before it: [16 December](checkpoint-2026-12-16-site.md).

## What the owner asked for

- Of the wing in the opening, drawn until then in many fine pencil strokes: “too messy make it sleek but artistic. same on the footer”. Of the clean outline that answered it: “should be artistic and animation. like handdrawn. same with the footer.”
- Of the opening: “add like bring your own subscription or something in a sexy way”.
- Of Recently shipped: “revamp this area into something better”.
- Of everything else: “and do overall polishes in areaas that u think could be wayyyy better”.

## What changed

- **One wing.** The logo is a sheet that bends in the air, drawn as ink a drawing at a time: a black body, and a white line that thickens and thins. The hand draws it as it arrives. Then it beats, throws curls of air off its tips, looks at the pointer, blinks, and rolls over now and then, or when it is pressed. It replaces the pencil wing, the orbits, the three-take outline and the 3D wings of the other pages, so the opening, the footer, the 404, Download, Ghost Plus and the changelog all fly the same one.
- **The opening.** “Bring your own subscription.” under the statement, with a slot that rolls through six plans. The wing looks at each as it comes in. On phones it takes the place of “Switch coding agents mid-chat.”, which the handoff right below shows.
- **Three stories to play.** The agent menu hands the chat to any of the five agents in it. Start chat deals one goal out as the five tasks on the board. Allow once on the phone lets both the phone and the computer go on. Each plays once by itself and again when pressed. The permission in the third used to stay unanswered. Now Allow once is seen to be pressed, and then it is answered.
- **Recently shipped.** One large card and two small ones became a list of the latest five releases, with their dates, beside the window each one changed.
- **The close.** Five small wings come in from both sides and hold formation over the last words. On phones the footer’s name is as wide as the screen and the wing flies over it.
- **The questions.** “Can I use my own subscription?” joins Getting started.
- **What a visit loads.** The 3D library was fetched on every visit to the home page and for the wings of the other pages. It is now fetched only near Game development, which halves the scripts of a first visit.
- **Blue.** The orbit that wore it is gone, so the arrow in the announcement is the one blue detail.

The Terms, the Privacy Policy and the verified notices were not touched.

## The plans it names

A plan is named only where its maker says that its agent signs in with it. Checked on 22 December 2026. Check them again before changing `home/Subscriptions.tsx`, which the questions read too.

| Agent | Plan | Its maker’s page |
| --- | --- | --- |
| Claude Code | Claude (Pro, Max or Ultra) | [Use Claude Code with your plan](https://support.claude.com/en/articles/11145838-use-claude-code-with-your-pro-max-or-ultra-plan) |
| Codex | ChatGPT | [Using Codex with your ChatGPT plan](https://help.openai.com/en/articles/11369540) |
| Cursor | Cursor | [CLI authentication](https://cursor.com/docs/cli/reference/authentication), [pricing](https://cursor.com/docs/account/pricing) |
| Grok Build | SuperGrok | [Grok Build](https://x.ai/news/grok-build-cli) |
| Antigravity | Google AI (Pro or Ultra) | [Plans](https://antigravity.google/docs/plans) |
| OpenCode | OpenCode Go | [Go](https://opencode.ai/docs/go/) |

Say that each agent signs in its own way. Ghost starts the agent; the agent does the signing in.

## Found on the way

- Choosing an older release let the page be scrolled sideways, by up to 6,786 pixels in Chromium: the newer windows fly past the reader, and a clip on the body is handed to the window, which can still be scrolled by script, by a link or by focus. The clip is on the root now, and a window flies only so far. A browser check walks every release and tries to scroll sideways at each.
- The deck of releases was drawn with a 3D perspective, which Playwright’s WebKit on Windows does not have. There it was one flat window, and no check noticed. A window’s size is now worked out from how far back it stands, which draws the same deck without 3D. Checks hold that it runs back and that it never covers its heading.
- An instant before a fold of the wing was finished, the hand’s easing could round past 1. The rest of the wing was then missing for one drawing. Safari’s clock moves in whole milliseconds, so a simulation puts it at almost three arrivals in a hundred there. The easing is held at 1 now, and a test draws those instants.
- A small wing drawn inside the wobble that the still drawings use broke into dashes. Small ones are the same flying wing with a heavier line and no air.
- Pictures stacked in one place would each have been read aloud. The ones that wait are hidden from readers as well as from sight, and each control says what it does next.

## How it was looked at

- **The development site** in Ghost’s own browser at 1276 pixels with motion, where the owner could watch it change.
- **Chromium and WebKit on Windows**, through Playwright: the whole page at 1440, 1276, 1024, 900, 768, 390 and 320, with motion, with motion reduced and without scripts. Each story in each of its states, and the phone’s answer frame by frame. The other pages at 1276 and 390.
- **Tests**: `static.test.mjs` and `browser.mjs` in both engines, with `drawn.mjs` for the wing, the stories and the releases. Each of its checks was run once against a page broken on purpose, to see it fail.

Safari on a Mac, a real phone and the site’s Worker with its headers are not covered by any of these.
