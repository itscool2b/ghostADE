# The Ghost logo

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="stacked-on-dark.svg">
    <img src="stacked-on-light.svg" alt="Ghost ADE, the ghost over its name" width="300">
  </picture>
</p>

One flat, light blue ghost, and the name beside it or under it. Everything here comes from the
owner's sheet, `logo-sheet.png`, to a tenth of a pixel. How the ghost moves and where it lives in the
product is in [the visual language](../visual-language.md#the-mark).

## Which file to take

| File | For |
| --- | --- |
| `lockup-on-light.svg`, `lockup-on-dark.svg` | The logo with its name. The first choice, wherever there is room for it (02 and 01 on the sheet). |
| `stacked-on-light.svg`, `stacked-on-dark.svg` | The same where there is more height than width (05 and 04). |
| `ghost.svg` | The ghost alone, where the name is already said beside it. |
| `ghost-small.svg` | The ghost at 24px wide and under. Its eyes are a little larger and twice as far apart, so they stay two. |
| `icon.svg`, `icon.png` | The icon, everywhere: the ghost on its white tile (06, the right one). The PNG is 1024px wide, for whoever takes no SVG. |
| `github-avatar.png` | An account's picture. It is a whole square, with room for the circle that is cut from it. |
| `github-social.jpg` | The card GitHub shows for a link to the repository. |

"On light" and "on dark" is the ground the file stands on: the name is near black on one and off
white on the other. The ghost is the same on both, and its eyes are holes, so they are always the
color behind it.

Two drawings on the sheet are not used: 03, with ADE in blue, and the dark tile of 06. The owner chose the
white one for every icon on 27 December 2026.

## Colors

| | | |
| --- | --- | --- |
| Ghost blue | `#8cc3ff` | the ghost, on every ground |
| Near black | `#0b0d12` | the name on light |
| Off white | `#f2f4f8` | the name on dark |
| Tile | `#ffffff` | under the ghost in every icon |
| Hairline | `#e3e5eb` | round a large tile, so that it has an edge on white |

The blue is a shape's color, not a text color: on white it has a contrast of 1.85 to 1. On the near
black it has 10.5 to 1.

## Using it

- Leave a quarter of the ghost's width clear on every side.
- The smallest lockup is 100px wide, and the smallest ghost 14px.
- Put it on white, on near black or on a plain, quiet color. Its two eyes must read at a glance.
- Keep it flat and in its own blue. No shading, no gradient, no outline, no shadow, no glow, no
  texture, no 3D and no other color.
- Do not stretch it, tilt it, redraw its eyes or set the name in a font. The name is a drawing.
- Write the name as [name.md](../../name.md) says: Ghost ADE first, Ghost after that.

## Where it comes from

`packages/ui/src/graphite/logoPaths.ts` is the one source: the outline, both pairs of eyes, the name,
and how the sheet sets them together. The app and the website draw from it in code (`Logo`,
`Wordmark` and `Ghost` in `@ghost/ui/graphite`) and load none of these files.

| To write again | Run |
| --- | --- |
| The SVGs, `icon.png` and `github-avatar.png` | `node packages/ui/scripts/write-brand.mts` |
| The app's icons, the tray, the Windows installer's picture and the window of the Mac's disk image | `pnpm --filter @ghost/desktop icons` |
| The iPhone's icon and marks | `pnpm --filter @ghost/ios generate` |
| The website's favicons | nothing: the site's build draws them |
| `github-social.jpg` and the website's own card | `node apps/web/scripts/product-images.mjs --only og` |

Tests fail when a file is not what its script draws. `packages/ui/scripts/icon.mts` draws every icon
that is made of pixels. An icon up to 48px wide has a drawing of its own and is never a large one
shrunk.
