# @ghost/ui

What the desktop app and [onghost.dev](https://onghost.dev) are built from: the ghost, the typeface,
the colors, and the shared parts. It ships as TypeScript source with no build step, and React 19 is
a peer dependency.

How Ghost looks, and why, is in [the visual language](../../docs/design/visual-language.md). Read it
before you change anything people can see. The logo as files, for use outside this code, is in
[docs/design/brand](../../docs/design/brand/README.md).

```tsx
import "@ghost/ui/graphite.css";
import { AgentMark, Ghost, Keycap, Wordmark } from "@ghost/ui/graphite";

// With class="g-root" on <html>:
<main>
  <Wordmark size={16} />
  <Ghost look />
  <AgentMark agent="claude" state="thinking" size={16} />
  <button type="button" className="g-button g-button-primary">
    Allow once <Keycap>↵</Keycap>
  </button>
</main>;
```

| Import | What it is |
| --- | --- |
| `@ghost/ui/graphite` | the components, and the plain functions behind them |
| `@ghost/ui/graphite.css` | the typefaces, the tokens, the base layer (opt in with `.g-root`) and the `g-*` parts |
| `@ghost/ui/graphite-tokens.css` | the `--g-*` variables alone |
| `@ghost/ui/themes.css` | every theme but Ghost's own, which is the tokens themselves |
| `@ghost/ui/art` | `Boil`, the hand-drawn line that moves, for the drawings in empty places |
| `@ghost/ui` | the agents' names and colors, whether motion is welcome, the springs; and the first look's orb and glass, which only the Design Lab and the app's stress test still draw |
| `@ghost/ui/orbit` | an earlier look, kept for the Design Lab |

"Graphite" and `--g-` are the names the look was first built under. They stay, and nobody reads them
in the product.

## The ghost

Everything about it is in `src/graphite`, and it is always the same flat, light blue shape.

- **`logoPaths.ts`** is the one source of the logo: its outline, its eyes, the small pair of eyes for
  24px and under, the name as an outline, and how the owner's sheet sets the two together
  (`LOCKUP`) and on the app's icon (`APP_ICON`).
- **`Logo`** is the logo standing still, and **`Wordmark`** the logo with its name, before it or
  over it. In running text, write the name.
- **`Ghost`** is the logo alive. It floats, blinks, looks about or at the pointer (`look`), and only
  looks and blinks where it is always in view (`calm`). Its handle lets it `watch` something,
  `cheer`, `twirl`, `vanish` and `appear`. Where motion is not wanted it is the logo.
- **`GhostLine`** is the ghost as one line that draws itself.
- **`ghostPose.ts`** and **`ghostTwirl.ts`** say what shape it has at a moment, **`ghostLife.ts`** and
  **`ghostMagic.ts`** how it behaves and what it throws off, **`ghostFlight.ts`** the arc it flies, and
  **`ghostFlier.ts`** drives it from place to place on a page. All but the last are plain functions,
  tested without a window.

It is decoration: the words beside it say what is so. It never stands in a list, a control, the
message box or a transcript, and it is never a loader (that is `PixelLoader`).

## Tokens and themes

- `graphite/tokens.css` holds Ghost's own look, light and dark: the colors, the type roles, the radii,
  the spacing and the motion. Timeless Sans is the typeface, Geist stands in for the scripts it
  lacks, and code is Geist Mono. `tokens.ts` mirrors the colors and the times for code, and
  `tokens.test.ts` keeps the two in step, checks the contrast on every layer and refuses blur.
- `graphite/themes.ts` is the source of every other theme: the colorways, the classics and one for
  each agent. A theme changes colors and nothing else, and the ghost keeps its blue in all of them.
  `themes.css` is written from it, and `themes.test.ts` fails on drift or on contrast.
- Every part is one class, and its states sit inside `:where()`, so one class of the app's own, loaded
  later, always wins.

## The shared parts

Buttons, cards, rows, sheets, steps, tabs and the rest are the `g-*` classes of `graphite.css`. Each is
listed with what it is for in [the visual language](../../docs/design/visual-language.md#shared-foundation).
The few that do something are components: `CopyButton`, `Keycap`, `Meter`, `PixelLoader` and
`StatusDot`. Use these before you make one, and never copy one.

## Marks that are not ours

`AgentMark`, `AgentLogo`, `ModelMark` and `BotMark` (`@ghost/ui/bot-mark`) show the logos of the
agents, the model makers and the assistants as their makers publish them; an agent without one shows
a two-letter code. They belong to their owners and are not covered by Ghost's license. Their sources
and terms are in [brand-marks.md](../../third-party/brand-marks.md). Timeless Sans has
[terms of its own](src/fonts/timeless-sans/README.md) too.

## Scripts

Each runs with plain Node, from the root of the repository.

| Script | What it writes |
| --- | --- |
| `node packages/ui/scripts/write-themes.mts` | `themes.css`, and the colors the desktop's native window takes |
| `node packages/ui/scripts/write-brand.mts` | the logo's files in `docs/design/brand` |

`scripts/icon.mts` draws icons as pixels. The desktop's icons (`pnpm --filter @ghost/desktop icons`),
the website's favicons and the account picture are made with it.

## Checks

```sh
pnpm --filter @ghost/ui test
pnpm --filter @ghost/ui typecheck
pnpm exec biome check packages/ui
```
