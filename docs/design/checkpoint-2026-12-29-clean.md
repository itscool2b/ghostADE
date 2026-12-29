# Steady, honest and clean, 29 December 2026

How Ghost 0.31 was asked for, made and checked. What the look is now: [visual-language.md](visual-language.md).

## What was asked for

The owner, on 28 December 2026: the empty chat's drawing "spams itself" during a dictation, "databases busy" and a restart refused although no agent worked, everything smoother, an "extremely polished clean UI" with the sidebar's top left named first, and "delete every theme except dark mode and light mode of just ghost", white the default.

## What it was, and what changed

| What was seen | What it was | Now |
| --- | --- | --- |
| "The database is busy" | Ghost's own cleanup of old chats read every saved message once for each of their files, in the one line that everything else waits in | A chat is marked deleted at once, and its data goes in small steps that live work goes between ([upkeep.rs](../../crates/ghost-core/src/chatstore/upkeep.rs)) |
| The restart was refused | Two dev servers an agent had left running | Commands end with Ghost and never hold it open; what has to be waited for is named ([native-shell.md](../native-shell.md#quitting-and-restarting)) |
| The drawing glitched | Its entrance played again at each change of the agent's status, and the lines wobbled under the pointer | An entrance plays once, and a drawing stands still once it is drawn |
| A dictation was lost | The same change of status threw it away | Only Escape and the X discard it |
| "Tacky" | Many shapes for the same things, and a tint on nearly every grey | The counts below |

## The look, counted

| | Before, light | Before, dark | Now, light | Now, dark |
| --- | --- | --- | --- | --- |
| Fills with a tint | 550 of 1,021 | 851 of 1,021 | 1 of 923 | 1 of 923 |
| Things with an outline | 461 | 461 | 99 | 99 |
| Of these inside another outline | 230 | 230 | 12 | 12 |
| Corner sizes, beside round marks and an agent's tile | 13 | 13 | 5 | 5 |
| Soft shadows | 4 | 1 | 2 | 1 |
| Heights of controls | 14 | 14 | 9 | 9 |

Read from what is really painted on the same 35 preview pages at 1440 by 900, in Chromium, before and after. What is still tinted is the colour of a person's own project. The outlines left inside another are a field or a button in something that floats, a web page in its pane, and the drawn windows in Appearance. `look-1` to `look-3` hold it on every surface: no tinted grey, five corners, two shadows, no height off the scale, no frame inside a frame.

## Smoothness, measured

`measure-smooth.mjs` at a quarter of the computer's speed, before and after. "On time" is the share of frames drawn when they were due.

| | On time | Longest task | Work in all |
| --- | --- | --- | --- |
| The first chat after a start | 96.8 → 97.6% | 169 → 98 ms | 288 → 208 ms |
| From one chat to the next | 96.7 → 96.7% | 113 → 78 ms | 483 → 381 ms |
| New chat | 97.8 → 97.6% | 111 → 83 ms | 658 → 596 ms |
| Settings | 97.0 → 99.0% | 91 → 74 ms | 621 → 515 ms |
| Light to dark | 97.9 → 98.3% | 101 → under 50 ms | 504 → 328 ms |
| The sidebar folds | 95.9 → 99.5% | under 50 ms | 393 → 280 ms |
| A turn of hundreds of steps grows | 95.9 → 100% | under 50 ms | 1,281 → 726 ms |
| A dictation into that chat | 96.1 → 100% | 52 → under 50 ms | 1,508 → 908 ms |
| An answer is written | 100 → 100% | under 50 ms | 1,041 → 837 ms |
| The browser pane opens | 97.0 → 99.5% | under 50 ms | 302 → 234 ms |
| The terminal opens | 98.6 → 100% | under 50 ms | 165 → 131 ms |

The aim was 95% on time in a chat with hundreds of steps, and no click that keeps the page for more than 100 ms. Both are met. The first chat after a start is the closest to the line, 98 to 110 ms from run to run, since its parts are drawn for the first time then.

## Quitting and cleaning up, measured

On a copy of a profile with several gigabytes of messages, while old chats were cleaned up:

- The longest wait of a request was 43 ms, and half of them took 2 ms or less. The version before gave no answer for 24 seconds.
- The window closed within a tenth of a second of the press. The version before showed a question that could only be confirmed, and stayed open.
- Killed in the middle, the next start finished the cleanup within a minute, and no other chat lost a row or a file.

## What only the real windows showed

None of the browser checks saw these. Each has one now, shown to fail without its cure.

- On macOS and Linux a chat left its end when a pane opened beside it: the list library tried a correction once more much later.
- Menus did not grow out of their button there: WebKit runs an animation of what a closed menu holds.
- Every terminal was laid out for twelve columns while Settings hid it, and went blank for a frame at each new size. In the window of Linux it also vanished while it moved.
- A menu closed and opened again at once did not take the keyboard.

## Decided on the way

- What is chosen is a soft grey and what is on is ink. It replaces the blue of 24 December.
- Follow my computer is a switch in Settings, off for new people. Whoever wore another theme keeps its light or dark.
- A chat does not open in two steps, as was planned. A closed menu draws nothing any more, so the header's controls cost less than two milliseconds, and a second step would only make the header blink.
- The remote page follows the phone's light or dark until its computer has said how it looks, as the rest of the website does since 29 December. The iPhone app is white until then.

## Not settled

- A window that did not answer on 27 December could not be made to happen again. The watchdog and `logs/ghost.log` will say what held it.
- The first chat after a start stands at the edge of the aim above.
