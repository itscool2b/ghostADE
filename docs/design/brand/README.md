# The Ghost logo

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="stacked-on-dark.svg">
    <img src="stacked-on-light.svg" alt="Ghost ADE, the ghost over its name" width="300">
  </picture>
</p>

One flat, light blue ghost in a navy cap that it wears backwards, and the name beside it or under it.
The ghost comes from the picture the owner chose on 29 December 2026, `ghost-given.png`, and the name
from the sheet before it, `logo-sheet.png`, both to a tenth of a pixel. How the ghost moves and where
it lives in the product is in [the visual language](../visual-language.md#the-mark).

## Which file to take

| File | For |
| --- | --- |
| `lockup-on-light.svg`, `lockup-on-dark.svg` | The logo with its name. The first choice, wherever there is room for it. |
| `stacked-on-light.svg`, `stacked-on-dark.svg` | The same where there is more height than width. |
| `ghost.svg`, `ghost-on-dark.svg` | The ghost alone, where the name is already said beside it. |
| `ghost-small.svg` | The ghost at 24px wide and under. Its eyes are a little larger and further apart, so they stay two. |
| `ghost-ink.svg` | The ghost where there is only one color, in that of the text around it. |
| `icon.svg`, `icon.png` | The icon, everywhere: the ghost on its white tile. The PNG is 1024px wide, for whoever takes no SVG. |
| `github-avatar.png` | An account's picture. It is a whole square, with room for the circle that is cut from it. |
| `github-social.jpg` | The card GitHub shows for a link to the repository. |

"On light" and "on dark" is the ground the file stands on: the name is near black on one and off
white on the other, and the cap is a step lighter on dark, where its navy would not be seen. The ghost
and its white eyes are the same on both.

The ghosts on the sheet are the ones before this one, without a cap: only its lettering is still used,
and its white tile, which the owner chose for every icon on 27 December 2026.

## Colors

| | | |
| --- | --- | --- |
| Ghost blue | `#90d5fd` | the ghost, on every ground |
| White | `#ffffff` | its eyes, on every ground |
| Navy | `#243a5e` | the cap on light |
| Lighter navy | `#3a5d97` | the cap on dark |
| Deep navy | `#10213f`, `#24406f` | under the brim and the button on top, on light and on dark |
| Near black | `#0b0d12` | the name on light |
| Off white | `#f2f4f8` | the name on dark |
| Tile | `#ffffff` | under the ghost in every icon |
| Hairline | `#e3e5eb` | round a large tile, so that it has an edge on white |

The blue is a shape's color, not a text color: on white it has a contrast of 1.6 to 1. On near black
it has 12 to 1. The cap has 11 to 1 on white, and 3 to 1 on near black in its lighter navy.

## Using it

- Leave a quarter of the ghost's width clear on every side.
- The smallest lockup is 100px wide, and the smallest ghost 14px.
- Put it on white, on near black or on a plain, quiet color. Its two eyes must read at a glance.
- Keep it flat and in its own colors. No shading, no gradient, no outline, no shadow, no glow, no
  texture, no 3D and no other color.
- It always wears its cap, and always backwards.
- Do not stretch it, tilt it, redraw its eyes or set the name in a font. The name is a drawing.
- Write the name as [name.md](../../name.md) says: Ghost ADE first, Ghost after that.

## Where it comes from

`packages/ui/src/graphite/logoPaths.ts` is the one source: the ghost, its cap, both pairs of eyes, the
name, their colors, and how they stand together. The app and the website draw from it in code (`Logo`,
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
