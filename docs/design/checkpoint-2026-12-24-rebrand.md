# The rebrand, 23 and 24 December 2026

How Ghost was rebuilt round its light blue ghost: what was asked for, what changed, what was found on the way and how it was looked at. What stands now is in [visual-language.md](visual-language.md), and where it came from in [reference-audit.md](reference-audit.md). The record before this one is the website's of [22 December](checkpoint-2026-12-22-site.md).

## What the owner asked for

- "Completely rebrand Ghost ADE (onghost.dev) around the new logo system, with a complete styling overhaul of both the app and the website." The sheet with the new logo is in [brand/](brand).
- Of the app: "Add excellent animations throughout, especially for the tours." "Make everything buttery smooth in the app."
- Of its light mode: "Revamp the app's light mode completely. Right now it looks bad: not a true white, and possibly grainy or off-white. Make it the best white theme possible. Use the light blue accents from the new logo throughout, placed in the best spots."
- Of the website: "Restart the website with a really nice white theme. Study the light mode of all four reference sites in full, take the best elements from every one of them." The four are Jack & Jill, Attio Offsite, Venice and Aside, with the weight on the last two.
- "Do not break any functionality at all."
- While it was being built, with the site open in front of them: no painted sky; the ghost stays the flat logo; Aside's typeface; "ALL IMAGES FROM THE APP ITSELF R THE HIGHEST QUALITY"; a mascot that "does like this magic twirl and pops in and out of the screen"; "there shouldnt be any black images on the site"; "make it bold. not just here"; "show the full phone animated. and bold"; "remember just copy the references"; blue backgrounds: "a few is fine"; and of three parts, that they glitched, were too long, or looked disorganized.
- Of Annotate: Escape has to leave Annotate, and it stopped the agent.

## What changed

- **One mark, one source.** The logo sheet was traced into `logoPaths.ts`. The app's icons, the tray, the favicons, the link cards, the README and the wordmark are all drawn from it. The wing is gone from every one of them.
- **The ghost is alive.** One component, on the site and in the app: it floats, blinks, looks at the pointer, leans as it flies, cheers when work is finished, twirls in a ribbon, and pops out of the air and back in. It has its place on the start screen, in New chat, at the foot of the sidebar, in setup and the tour, on the error page and in every drawing of an empty page.
- **Light is white.** Window, panes and menus are white and opaque up to the title bar. Blue is where it says something: what is chosen, what is on, what is going on, Send. Every other theme's light look was cut again on the same plan.
- **Dark is near black and neutral**, with its glass.
- **One typeface.** Timeless Sans took the place of Geist and of the serif.
- **Things move as one set.** What is chosen slides to the next choice, menus grow out of their button, and a change of appearance opens over the window as a circle from the hand. The window waits for its page, so neither a white nor a black frame comes first.
- **Defaults.** A new profile opens in the Ghost theme and follows the system. One that still wore Gruvbox Dark, the default since 16 December, moves to Ghost once and stays dark. A theme somebody chose stays theirs.
- **Annotate** has keys of its own. Escape closes the note, then Annotate, and never reaches the agent. A page gets the keyboard only when the person began in it.
- **The website** was started again: white, three fields of blue, one neutral ground, every part in one window. It has a new opening, ten agents in one row of windows, stories told in chapters, a whole phone, a film of one working day in the app, a library of twelve things, privacy, questions, and a close with a crowd of ghosts. The theme wall, the Games part and the list of what shipped were built in white first and then taken out.
- **Pictures.** Every picture of the app was taken again, in light, saved without loss and at the density a screen needs. The film is cut from the running app and compared with it dot for dot.

The Terms, the Privacy Policy and the verified notices were not touched.

## Found on the way

- **Escape in Annotate reached the agent.** After Annotate was pressed the keyboard was still in Ghost's own window, so Escape fell through to the chat and stopped the turn, and held down it force-stopped it. The page now has the keyboard while Annotate is on, a press takes one step back, and one place decides what may stop a turn (`lib/chat/turnEscape.ts`). The Game pane's pointing, its notes and an open asset had the same hole. A page that asks for Annotate by itself would have been given what was being typed in the chat; it is not, any more.
- **Light on glass showed the dark page through itself.** Windows turned its material light as soon as the choice was saved, while the page was still opening over the old one, so what was left of the dark page washed out. On glass the window now waits until the page says it has turned.
- **A black frame came first.** The app's page began in dark, whatever the profile wore. It has no ground of its own now until it knows its look, and the window's color, which the shell has already painted in the right theme, stands there.
- **Six half-transparent pictures over one another.** The agents' windows faded through each other, and at the wrong moment all of them were visible at once. Nothing dense fades over anything dense now: the ten windows are one row that slides by a single transform.
- **Pictures were wrong in ways nobody would look for.** At two pixels to a point a headless browser's WebGL draws a terminal's letters several times too large, and Windows' letter smoothing leaves colored edges that only suit one screen. The studio draws without WebGL and smooths in grey.
- **A film can show what the app never did.** The shade under an open note was photographed into the page beneath it, and dark arcs stood in the corners of light pictures. So the script lays every part over the last as the page does and compares each moment with the whole window, dot for dot. A step that differs fails.
- **An unknown token inside `clamp()` drops the whole declaration** without a word, and a button lost its margin that way. The style gate names a token nothing defines.
- **What is chosen could not be as blue as wanted.** On the open chat's row the small grey words under the wash fall below 4.5:1 above 13% in Ghost's dark and 10% in the other themes, so there the wash stops, and the edge says the rest.
