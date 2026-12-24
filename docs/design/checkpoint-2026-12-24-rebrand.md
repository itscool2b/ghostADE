# The rebrand, 23 and 24 December 2026

How Ghost was rebuilt round its light blue ghost: what was asked for, what changed, what was found on the way and how it was looked at. What stands now is in [visual-language.md](visual-language.md), and where it came from in [reference-audit.md](reference-audit.md). The record before this one is the website's of [22 December](checkpoint-2026-12-22-site.md).

## What the owner asked for

- "Completely rebrand Ghost ADE (onghost.dev) around the new logo system, with a complete styling overhaul of both the app and the website." The sheet with the new logo is in [brand/](brand).
- Of the app: "Add excellent animations throughout, especially for the tours." "Make everything buttery smooth in the app."
- Of its light mode: "Revamp the app's light mode completely. Right now it looks bad: not a true white, and possibly grainy or off-white. Make it the best white theme possible. Use the light blue accents from the new logo throughout, placed in the best spots."
- Of the website: "Restart the website with a really nice white theme. Study the light mode of all four reference sites in full, take the best elements from every one of them." The four are Jack & Jill, Attio Offsite, Venice and Aside, with the weight on the last two.
- "Do not break any functionality at all."
- While it was being built, with the site open in front of them: no painted sky; the ghost stays the flat logo; Aside's typeface; "ALL IMAGES FROM THE APP ITSELF R THE HIGHEST QUALITY"; a mascot that "does like this magic twirl and pops in and out of the screen"; "there shouldnt be any black images on the site"; "make it bold. not just here"; "show the full phone animated. and bold"; "remember just copy the references"; blue backgrounds: "a few is fine"; and of three parts, that they glitched, were too long, or looked disorganized.
- And once most of it stood: "i hate hwo eveything is so big. zoom out damn", "maek sure EVERY PLATFORM AND RESOLUTION IS PERFECT", "copy the font from aside and grok".
- Of Annotate: Escape has to leave Annotate, and it stopped the agent.

## What changed

- **One mark, one source.** The logo sheet was traced into `logoPaths.ts`. The app's icons, the tray, the installer, the favicons, the link cards, the README and the wordmark are all drawn from it, each for the size it is seen at. The wing is gone from every one of them.
- **The ghost is alive.** One component, on the site and in the app: it floats, blinks, looks at the pointer, leans as it flies, cheers when work is finished, twirls in a ribbon, and pops out of the air and back in. It has its place on the start screen, in New chat, at the foot of the sidebar, in setup and the tour, on the error page and in every drawing of an empty page.
- **Light is white.** Window, panes and menus are white and opaque up to the title bar. Blue is where it says something: what is chosen, what is on, what is going on, Send. Every other theme's light look was cut again on the same plan.
- **Dark is near black and neutral**, with its glass.
- **One typeface.** Timeless Sans took the place of Geist and of the serif.
- **Things move as one set.** What is chosen slides to the next choice, a list makes room for what comes, menus grow out of their button, and a change of appearance opens over the window as a circle from the hand. The window waits for its page, so neither a white nor a black frame comes first.
- **Setup** is four steps on the window's own ground. The ghost draws itself, flies into the greeting, and from then on stands in a picture that grows with the answers: the agents found fly in round it, and a line runs in for each thing that is joined.
- **The tour** was built again. The ghost flies from one control to the next behind a light, each card plays a small scene of the app at work, and seven stops are tried on the real control without sending or starting anything. Chapters go on where they were left. What a profile had seen before still counts.
- **What's new** opens on a picture of the new look, offers it in one click to a profile on another theme, and gives the earlier theme back as easily.
- **Defaults.** A new profile opens in the Ghost theme and follows the system. One that still wore Gruvbox Dark, the default since 16 December, moves to Ghost once and stays dark. A theme somebody chose stays theirs.
- **Annotate** has keys of its own. Escape closes the note, then Annotate, and never reaches the agent. A page gets the keyboard only when the person began in it.
- **The iPhone app** has the same ghost, alive, the same drawings, colours and type, generated from the same sources, and an icon in white, near black and one tint.
- **The website** was started again: white, three fields of blue, one neutral ground, every part in one window. It has a new opening, nine agents in one row of windows, stories told in chapters, a whole phone, a film of one working day in the app, a library of twelve things, privacy, questions, and a close with a crowd of ghosts. The theme wall, the Games part and the list of what shipped were built in white first and then taken out.
- **Everything is a size smaller.** The site was measured against Aside's and Grok's pages and its scale cut to theirs. A part's title went from 38 to 74px at a weight of 650 down to 28 to 44 at 500, the opening from as much as 176px to 64 at most, the column from 1312px to 1120 and the buttons from 36 and 44px to 34 and 40. The app's ordinary surfaces already had the Grok Bot app's sizes; its few large words came down a step, and so did the iPhone app's.
- **Pictures.** Every picture of the app was taken again, in light, saved without loss and at the density a screen needs. The film is cut from the running app and compared with it dot for dot.

The Terms, the Privacy Policy and the verified notices were not touched.

## Found on the way

- **Escape in Annotate reached the agent.** After Annotate was pressed the keyboard was still in Ghost's own window, so Escape fell through to the chat and stopped the turn, and held down it force-stopped it. The page now has the keyboard while Annotate is on, a press takes one step back, and one place decides what may stop a turn (`lib/chat/turnEscape.ts`). The Game pane's pointing, its notes and an open asset had the same hole. A page that asks for Annotate by itself would have been given what was being typed in the chat; it is not, any more.
- **A hidden page kept the keyboard.** In the real app a page is a window of its own, and Windows leaves the keyboard in a window it hides: the words typed for a note, and the note's own Escape, went to the page behind it and were lost. A note, the address bar and a dialog in front of a page now take the keyboard back, and a page that leaves the panel gives it up.
- **Light on glass showed the dark page through itself.** Windows turned its material light as soon as the choice was saved, while the page was still opening over the old one, so what was left of the dark page washed out. On glass the window now waits until the page says it has turned.
- **A black frame came first.** The app's page began in dark, whatever the profile wore. It has no ground of its own now until it knows its look, and the window's color, which the shell has already painted in the right theme, stands there.
- **Six half-transparent pictures over one another.** The agents' windows faded through each other, and at the wrong moment all of them were visible at once. Nothing dense fades over anything dense now: the windows are one row that slides by a single transform.
- **Pictures were wrong in ways nobody would look for.** At two pixels to a point a headless browser's WebGL draws a terminal's letters several times too large, and Windows' letter smoothing leaves colored edges that only suit one screen. The studio draws without WebGL and smooths in grey.
- **A film can show what the app never did.** The shade under an open note was photographed into the page beneath it, and dark arcs stood in the corners of light pictures. So the script lays every part over the last as the page does and compares each moment with the whole window, dot for dot. A step that differs fails.
- **An unknown token inside `clamp()` drops the whole declaration** without a word, and a button lost its margin that way. The style gate names a token nothing defines.
- **What is chosen could not be as blue as wanted.** On the open chat's row the small grey words under the wash fall below 4.5:1 above 13% in Ghost's dark and 10% in the other themes, so there the wash stops, and the edge says the rest.
- **At 16 pixels the ghost had one eye.** Every icon was one large drawing made smaller, and the two eyes ran into one grey mark in a tab, a taskbar and the tray. Each size has a drawing of its own now, on whole pixels (`packages/ui/scripts/icon.mts`), and a test fails when a file is not what the script draws.
- **The chat covered the notifications.** The sidebar had become a layer of its own, so what opens from its foot over the chat was cut off at its edge and could not be pressed there. The layer is the list's now, and every menu and popover was opened before and after to look for another.
- **A small ghost laid out the whole page.** A living ghost that is itself the item of a grid or a flex box has the page laid out again with every one of its frames, at several times the cost: on the start screen, in setup and on the site. It stands in a plain box everywhere now.
- **The site promised an agent the app cannot run.** It and the README said "any agent that speaks ACP", but the app has a fixed list of nine. The sentence is gone.

## How it was looked at

On one Windows 11 computer, in development builds, with nothing published.

- **The website**: every part and every page, in Chromium and in Playwright's WebKit, from 320 to 2560 pixels wide: with a pointer, by keyboard, by link, without JavaScript, under reduced motion and in print. What moves was filmed five times slower and read frame by frame.
- **The app**, in its browser fixtures (`?preview=`), which run the production components on invented data: both engines, both appearances, several themes. The browser checks in `apps/desktop/scripts` ran beside a copy from before the rebrand, so that a new fault could be told from an old one.
- **Smoothness.** The app's production build, with the processor slowed four times, was measured before and after: the same within noise, but for Settings, which is busy some 970 ms as it opens where it was 800 (the ghost beside its list). The site's film kept more than 99% of its frames on time under the same brake.
- **Tests.** 1,418 of the desktop and 314 of the shared parts passed on the way (commit a83eed5c). The last full run is in the pull request.

Not covered by any of this, and to be looked at in a native build: the window's material, caption and tray on Windows and macOS, and the installer; whether Annotate hands the page the keyboard in WebView2 itself; a real iPhone; Safari on a Mac (Playwright's WebKit on Windows paints a variable font at one weight, so weights were judged in Chromium alone); and the site's Worker with its headers.
