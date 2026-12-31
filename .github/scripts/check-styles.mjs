/**
 * Keeps the desktop app's stylesheets on Graphite (docs/design/visual-language.md, section 3).
 * Every colour, space, radius, type size, line height, weight and duration in
 * apps/desktop/src/**\/*.css must come from a --g-* token. It fails on:
 *
 * - raw hex colours, including %23-encoded ones inside data URLs;
 * - px, rem or em lengths in margin, padding and gap (use --g-space-*; 0 and 1px hairlines pass);
 * - px, rem or em lengths in border radii (use --g-radius-*);
 * - font sizes and line heights that are not tokens (inherit and normal pass);
 * - font weights that are not the weight tokens (--g-weight-regular, -medium, -semibold), which
 *   each platform grades so text reads the same weight everywhere;
 * - transition and animation times that are not --g-dur-* tokens (0ms and 0s pass).
 *
 * It also fails, in the app, the website and the shared styles, on a token that nothing defines:
 * `var(--g-space-10)` with no such step makes the browser drop the whole declaration, silently
 * (the Update pill lost its padding that way, 19 November 2026).
 *
 * In the app's stylesheets and the shared primitives (packages/ui/src/graphite), outside the token
 * files themselves, it fails on what breaks a theme (Main, 4 December 2026):
 *
 * - a raw colour: hex, rgb(), hsl() and the other colour functions, or a named colour in a colour
 *   property, custom property definitions included (a colour named in a component is a second
 *   palette that no theme or appearance reaches);
 * - a soft shadow that is not a shadow token: a box-shadow layer that blurs must be
 *   var(--g-shadow-*) or var(--ui-*-shadow*); hairline rings (no blur) pass;
 * - a control height off the three (24, 28 and 32px, with the 30px row): a height on a button,
 *   field or select, or a --g-button-h, must be var(--g-control-sm), var(--g-control),
 *   var(--g-control-lg) or var(--g-row);
 * - a height off the scale on anything else (the Ghost standard, 9 December 2026): whatever stands
 *   from 24 to 68px tall is a control, a row, a tile, a tab or a band, so a height or a minimum
 *   height in that band is one of the tokens (tokens.css, "Control heights") or a sum of them and
 *   the spacing steps. Under 24px is a mark's own size (a dot, a bar, an icon, a badge), over 68px
 *   is layout (a well, a pane, a drawing), and a text area is as tall as its lines.
 *
 * The shared primitives' own stylesheet (graphite.css) is held to the scales as the app's are: its
 * spacing, radii, type and times are tokens, and the few optical values it keeps are on the
 * allowlist with their reasons.
 *
 * And in the app's and the shared primitives' components, on a raw colour in an inline style.
 *
 * In all of them it fails on a pseudo-element inside :is(), :where(), :not() or :has(), which the
 * browser leaves out silently, on what a container's height takes off the page with display: none,
 * whose entrances then play again in every layout, and on what Windows' high contrast leaves unsaid, which draws neither
 * our shadows nor our fills: a part that takes its focus ring away and gives it none, an edge that
 * is only a shadow, a choice that is only a fill, a mark filled with an ink, a tone that has no shape
 * and words on a fill that keep no ink of their own.
 *
 * The website's own sheets (apps/web/app/styles) keep to the site's system, which its base.css
 * defines (docs/design/visual-language.md, "Website"). The sheets that lay its pages out fail on:
 *
 * - a length in margin, padding or gap that is not a --sp-* step (0 and 1px hairlines pass);
 * - a radius that is not var(--r), var(--r-pill) or var(--r-xs) (0 and 50% pass);
 * - a type size or line height that is not a --t-* size or its --l-* height (a size in em, for
 *   code set in a line, passes);
 * - a weight that is not 400, 500 or the statements' own, var(--s-heavy).
 *
 * The remote page follows the app's Graphite tokens and touch measurements. All sheets,
 * including mock.css, scenes.css and phone.css (the app drawn at its own measures),
 * fail, outside base.css's palettes, on a raw colour (rgb() of a palette's
 * channels at an alpha passes), and everywhere on what blurs or glows: a blur or drop-shadow
 * filter, a backdrop filter, a soft shadow. One motion is allowed (owner, 8 December 2026, after
 * Venice): what arrives may sharpen out of a blur, so a blur filter inside @keyframes passes.
 * Nothing rests blurred, and a drop shadow fails there too.
 *
 * Other custom property definitions are not checked: a value given a name is a token by
 * definition. The allowlist below holds the few justified exceptions, each with its reason; an
 * entry that no longer matches anything fails too, so the list only shrinks.
 *
 * Usage: node .github/scripts/check-styles.mjs [repository root]
 */
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Justified exceptions: the file, a fragment of the declaration (or of the line, in a component),
 * and why it stays. Desktop stylesheets are named from apps/desktop/src, as the reports name them;
 * everything else from the repository's root. An entry without a fragment covers its whole file.
 * One that rests on a line of high contrast names the selector which draws it, `by`, and is none
 * without that line.
 */
export const ALLOWLIST = [
  {
    file: "chat.css",
    fragment: "background-color: color-mix(in srgb, var(--g-accent-line)",
    reason:
      "Find's own mark: the sheet lies over the found words in a WebKit without highlights, so they have to be read through it.",
  },
  {
    file: "components/browser/browser.css",
    fragment: "background-color: color-mix(in srgb, var(--g-accent-line)",
    reason: "What Annotate picked in the page: its pane of light, which the page is seen through.",
  },
  {
    file: "components/game/game.css",
    fragment: "background-color: color-mix(in srgb, var(--g-volt)",
    reason: "What a pick would take in the game: a pane of light over it, as in the browser.",
  },
  {
    file: "components/chat/canvas.css",
    fragment: "font-size: var(--canvas-editor-size)",
    reason:
      "The canvas's text box sits over the drawing's own text at the current zoom, so its size is the drawing's, not the interface's scale.",
  },
  {
    file: "components/chat/canvas.css",
    fragment: "line-height: 1.3",
    reason:
      "The canvas's text box lines up with the drawing's text, which the SVG and the export set at 1.3 of its size.",
  },
  {
    file: "components/setup/setup.css",
    fragment: "0.01ms !important",
    reason: "The app's reduced-motion switch ends every animation at once and still fires its end.",
  },
  {
    file: "apps/web/app/styles/features.css",
    fragment: "font-size: 0",
    reason:
      "Words a small picture leaves out: they take no room and keep their box, so their row does not arrive again at every change of height.",
  },
  {
    file: "dev/glass-preview.css",
    reason:
      "A development fixture that paints a colourful desktop wallpaper behind the window, to test the window material; it is the world outside Ghost, not Ghost.",
  },
  {
    file: "apps/desktop/src/dev/browserPreview.tsx",
    fragment: 'background: "#fafafa"',
    reason:
      "The fixture's stand-in for a web page, which the native browser draws in the page's own colours, not Ghost's.",
  },
  {
    file: "shell.css",
    fragment: "height: 52px",
    reason:
      "The command palette's query is the palette's header line, set at its title's scale, not a form field (visual-language, Ghost: the command palette's rows).",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: "--g-button-h: 36px",
    reason:
      "Setup's full-window pages (onboarding, cloning a first project) keep their larger answers, set before Main and not a dialog's or a toolbar's.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: "--g-button-h: 44px",
    reason: "The remote page's answers on a phone, 44px touch targets.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: "padding: 0 10px",
    reason:
      "A 28px pill, a segment and a field keep 10px at their sides: between the steps (8 reads cramped beside a 13px word, 12 loose), and the scale has no 10 on purpose.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: "padding: var(--g-space-6) 10px",
    reason: "A text area's sides line up with a field's 10px.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: "padding-right: 28px",
    reason: "Room for a select's 12px chevron, 10px from the field's edge and 6px from its words.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: "padding: 0 9px",
    reason: "A 22px chip's sides: 9px sets its word optically inside the pill's round ends.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: "padding: 0 5px",
    reason: "A 20px keycap's sides, so one letter makes a square key.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: "line-height: 1",
    reason:
      "An agent's letter in its mark and the wordmark are one line set in a box of their own size, not running text.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: "padding-top: 0.06em",
    reason: "Centres an agent's letter optically in its mark, at whatever size the mark is.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: "g-pixel-on 40ms",
    reason: "A pixel of the drawn check turns on in one step; the component sets each one's delay.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: "gap: 0.327em",
    reason: "The wordmark's ghost stands off its words by a share of the type, at every size.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: "gap: 0.305em",
    reason: "Stacked, the ghost stands over the words by a share of the type, as the sheet has it.",
  },
  {
    file: "components/chat/new-chat.css",
    fragment: "min-height: 64px",
    reason:
      "The start screen's message box is a text area: two lines and its padding, then it grows.",
  },
  {
    file: "components/browser/browser.css",
    fragment: "min-height: 44px",
    reason: "An annotation's note is a text area: two lines, then it grows.",
  },
  {
    file: "components/setup/agent-connect.css",
    fragment: "height: 66px",
    reason: "The hub of the drawing of agents joining Ghost, sized for the drawing.",
  },
  {
    file: "components/setup/agent-connect.css",
    fragment: "height: 44px",
    reason: "An agent's tile in that drawing, sized for the drawing.",
  },
  {
    file: "styles/chat-images.css",
    fragment: "height: 68px",
    reason: "A draft picture's thumbnail in the message box: a picture's size, not a row's.",
  },
  {
    file: "chat.css",
    fragment: ".chat-permission-dock:focus-visible",
    reason: "Only a script gives a request the focus, to have it read out: no key goes there.",
  },
  {
    file: "components/tour/tour.css",
    fragment: ".tour",
    reason: "The tour's layer over the window, which only a script focuses: no key goes there.",
  },
  {
    file: "apps/web/app/styles/phone.css",
    fragment: ".r-app-icon > .g-agent-mark",
    reason: "A picture of an app's icon: the outline is the mark's own hairline, not a ring.",
  },
  {
    file: "shell.css",
    fragment: ".chat-main:is(:has(.changes-panel), :has(.ui-pane:not([data-full])))",
    reason:
      "The line is a pane's edge, not a ring: beside another pane it is drawn round the chat alone, by .chat-view::before.",
  },
  {
    file: "styles/chat-images.css",
    fragment: ".chat-image .chat-image-remove",
    reason: "A picture's cross is a .g-button, whose clear border high contrast draws.",
  },
  {
    file: "motion.css",
    fragment: ".ui-pulse::after",
    reason: "Never drawn: the dot stands still, so the ring round it stays clear.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: ".g-button-outline",
    reason: "Always a .g-button too, whose clear border high contrast draws.",
  },
  {
    file: "apps/web/app/styles/base.css",
    fragment: ".btn-quiet",
    by: ".btn",
    reason: "Always a .btn too, which has a border of its own in high contrast.",
  },
  {
    file: "components/setup/agents.css",
    fragment: ".agents-split .agent-row-toggle::before",
    reason:
      'Clear until its row is [aria-selected="true"], which is on the list of what is chosen.',
  },
  {
    file: "shell.css",
    fragment: '.chat-inbox-bell[data-attention="error"] > .chat-inbox-count',
    reason: "A count, not a mark: in the list it opens, what failed wears its cross.",
  },
  {
    file: "packages/ui/src/graphite/graphite.css",
    fragment: ".g-px-red",
    reason:
      "The light that walks round a loader: what failed has stopped, and has a mark of its own.",
  },
];

const SPACING = /^(?:margin|padding)(?:-[a-z-]+)?$|^(?:row-|column-)?gap$/;
const RADIUS = /^border(?:-[a-z]+)*-radius$/;
const LENGTH = /(?<![\w-])(-?\d*\.?\d+)(px|rem|em)\b/g;
const HEX = /#[0-9a-fA-F]{3,8}\b|%23[0-9a-fA-F]{3,8}\b/;
const TIME = /(?<![\w-])(\d*\.?\d+)(ms|s)\b/g;
const WEIGHTS = new Set(["inherit"]);

/** The files that define the palette and the shadows: raw values belong here and nowhere else. */
export const TOKEN_FILES = new Set([
  "packages/ui/src/graphite/tokens.css",
  "apps/desktop/src/ui-tokens.css",
]);

const COLOUR_FUNCTION = /(?<![\w-])(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(/i;
const COLOUR_PROPERTY =
  /^(?:color|background(?:-color)?|border(?:-(?:top|right|bottom|left|block|inline)(?:-start|-end)?)?(?:-color)?|outline(?:-color)?|fill|stroke|caret-color|accent-color|text-decoration(?:-color)?|column-rule(?:-color)?|box-shadow|text-shadow)$/;
const NAMED_COLOUR =
  /(?<![\w-])(?:white|black|red|green|blue|gray|grey|silver|orange|yellow|purple|pink|navy|teal)(?![\w-])/i;
/**
 * A mix that holds one of the tokens with a hue: the ghost's blue, or what says how something
 * stands. As a ground it is the pale tint the app was full of until Ghost had two looks and plain
 * greys (owner, 28 December 2026).
 */
const TINTED =
  /color-mix\((?:[^()]|\([^()]*\))*var\(--g-(?:ghost|accent|volt|focus|heat|green|red|warning)(?:-[a-z]+)?\)/i;
const GROUND = /^background(?:-color|-image)?$/;
/** Corners in per cent: a circle, and an app's own mark, which keeps its shape at any size. */
const ROUND = new Set([22, 50]);
const SHADOW_TOKEN = /^var\(--(?:g-shadow[\w-]*|ui-[\w-]*shadow[\w-]*)\)$/;
const CONTROL_HEIGHT =
  /^(?:var\(--g-(?:control-sm|control|control-lg|row|button-h)\)|auto|none|inherit|0|100%|fit-content)$/;
const HEIGHT = /^(?:height|min-height|block-size|min-block-size)$/;
/**
 * The band the scale of heights owns, in px: from the smallest control (24) to a card's row with a
 * tile (68). Under it stand marks (dots, bars, icons, badges) and over it layout (wells, panes,
 * drawings), which are sizes of their own.
 */
export const SCALE_BAND = [24, 68];

/** Comments become spaces, so offsets and line numbers stay true. */
function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, (comment) => comment.replace(/[^\n]/g, " "));
}

/** Splits at commas outside parentheses and brackets: a selector list, or a shadow's layers. */
function splitTop(value) {
  const parts = [];
  let depth = 0;
  let current = "";
  for (const character of value) {
    if (character === "(" || character === "[") depth++;
    if (character === ")" || character === "]") depth--;
    if (character === "," && depth === 0) {
      parts.push(current.trim());
      current = "";
    } else current += character;
  }
  parts.push(current.trim());
  return parts.filter(Boolean);
}

/** Every block's opening offset, closing offset and prelude (its selector or at-rule). */
function blocksOf(text) {
  const blocks = [];
  const open = [];
  let start = 0;
  for (let at = 0; at < text.length; at++) {
    const character = text[at];
    if (character === "{") {
      open.push({ open: at, prelude: text.slice(start, at).trim() });
      start = at + 1;
    } else if (character === "}") {
      const block = open.pop();
      if (block) blocks.push({ ...block, close: at });
      start = at + 1;
    } else if (character === ";") start = at + 1;
  }
  return blocks;
}

/** Whether an offset is inside a @keyframes rule, in any of its frames. */
function inKeyframes(blocks, offset) {
  return blocks.some(
    (block) =>
      block.open < offset &&
      offset < block.close &&
      /^@(?:-webkit-)?keyframes\b/i.test(block.prelude),
  );
}

/** The selector of the innermost rule around an offset. */
function selectorAt(blocks, offset) {
  let inner = null;
  for (const block of blocks)
    if (block.open < offset && offset < block.close && (!inner || block.open > inner.open))
      inner = block;
  return inner?.prelude ?? "";
}

/**
 * Whether a selector list styles a control that takes one of the three heights: a button, a field or a
 * select (by Graphite's class, by tag, or by a class named "-input"). Pseudo-elements, text areas,
 * check boxes, radios, switches and ranges are not.
 */
export function stylesControl(selector) {
  return splitTop(selector).some((one) => {
    const compounds = one.split(/\s*[>+~]\s*|\s+(?![^[(]*[\])])/);
    const subject = compounds[compounds.length - 1] ?? "";
    // A pseudo-element and a text area (as tall as its lines) are not controls of one height.
    if (subject.includes("::") || /textarea/.test(subject)) return false;
    if (
      /\[(?:type=["']?(?:checkbox|radio|range|color|file|hidden)|role=["']?switch)\b/.test(subject)
    )
      return false;
    return (
      /\.g-(?:button|input|select)(?![\w-])/.test(subject) ||
      /^(?:input|select)(?![\w-])/.test(subject) ||
      /\.[\w-]+-input(?![\w-])/.test(subject)
    );
  });
}

/** The last compound of each selector in a list: what the rule styles. */
function subjectsOf(selector) {
  return splitTop(selector).map((one) => {
    const compounds = one.split(/\s*[>+~]\s*|\s+(?![^[(]*[\])])/);
    return compounds[compounds.length - 1] ?? "";
  });
}

/** A selector's compounds, each with what joins it to the one before: "a > b:is(c d)" is "a", then "b:is(c d)" by ">". */
function stepsOf(selector) {
  const steps = [];
  let depth = 0;
  let current = "";
  let by = "";
  const push = () => {
    if (current) steps.push({ by: by.trim(), compound: current });
    if (current) by = "";
    current = "";
  };
  for (const character of selector) {
    if (character === "(" || character === "[") depth++;
    if (character === ")" || character === "]") depth--;
    if (depth === 0 && /[\s>+~]/.test(character)) {
      push();
      by += character;
    } else current += character;
  }
  push();
  return steps;
}

/** The same without what joins them. */
const compoundsOf = (selector) => stepsOf(selector).map(({ compound }) => compound);

/** Whether what a compound can be is few things: it names a class, an id or an attribute. */
function named(compound) {
  let own = "";
  const choices = [];
  for (let at = 0; at < compound.length; at++) {
    const [group] = /^:[a-z-]+\(/.exec(compound.slice(at)) ?? [];
    if (!group) {
      own += compound[at];
      continue;
    }
    let end = at + group.length;
    for (let depth = 1; depth > 0 && end < compound.length; end++)
      depth += compound[end] === "(" ? 1 : compound[end] === ")" ? -1 : 0;
    if (/^:(?:is|where)\(/.test(group)) choices.push(compound.slice(at + group.length, end - 1));
    at = end - 1;
  }
  return (
    /[.#[]/.test(own) ||
    choices.some((list) => splitTop(list).every((one) => named(compoundsOf(one).at(-1) ?? "")))
  );
}

/**
 * The selectors in a list that make Chromium style the page anew at every small change on it. It
 * keeps one list of what a `:has()` may restyle, for all of them together, and goes through it at each
 * change near any of them. A rule with one before its last part puts that last part on the list: a
 * class adds what wears it, a tag or "any element" adds the page. Three such rules had the whole
 * window styled with every word of a streamed answer (December 2026).
 */
export function wideAfterHas(selector) {
  return splitTop(selector).filter((one) => {
    const compounds = compoundsOf(one);
    const last = compounds.pop() ?? "";
    return compounds.some((compound) => compound.includes(":has(")) && !named(last);
  });
}

/**
 * The selectors in a list that ask the page itself what it holds to style something else, as
 * `:root:has(.menu) .card` does. The question then hangs over the whole page: whatever changes anywhere
 * on it has the browser style the something else again, and with it what is beside. Two such rules had
 * every word of a streamed answer style half as much again (December 2026). What changes says so
 * itself, in an attribute. What the page asks for its own sake passes: `body:has(> .page)`.
 */
export function asksPage(selector) {
  return splitTop(selector).filter((one) =>
    compoundsOf(one)
      .slice(0, -1)
      .some(
        (compound) =>
          /^(?::(?:is|where)\()?(?::root|html|body|main)(?![\w-])/.test(compound) &&
          compound.includes(":has("),
      ),
  );
}

/**
 * The selectors in a list for what follows something and names neither: `.rows > * + *`, `li + li`.
 * Chromium keeps one list of what a part that comes or goes may restyle, for all such rules together,
 * and it is good for everything beside that part and in it. A tag puts every part of its kind on the
 * list, a `*` simply everything: each row that came to a long chat or left it had some 1,300 parts
 * styled anew, 5 ms of work (December 2026). `.rows > :where(:not(:first-child))` means the same and
 * asks each part only about itself. A class, an attribute or a state on either side is enough.
 */
export function restylesAfter(selector) {
  const told = (compound) =>
    named(compound) || /(?<!:):[a-z]/.test(turned(compound, () => "").replace(/::[\w-]+/g, ""));
  const wide = (one) => {
    const steps = stepsOf(one);
    return steps.some(
      ({ by, compound }, at) =>
        (at > 0 && /[+~]/.test(by) && !told(compound) && !told(steps[at - 1].compound)) ||
        bracketsOf(compound).some(({ kind, choices }) => kind !== "has" && choices.some(wide)),
    );
  };
  return splitTop(selector).filter(wide);
}

/**
 * The selectors in a list that give the root a selection or a highlight of its own, as a bare
 * `::selection` does. Chromium then styles the whole page as a view transition begins, and again as
 * it ends: the window stood still for them before it turned to another look (December 2026).
 */
export function highlightsRoot(selector) {
  return splitTop(selector).filter(
    (one) =>
      compoundsOf(one).length === 1 &&
      /^(?:\*|html|:root)?::(?:selection|highlight\(|target-text|spelling-error|grammar-error)/.test(
        one,
      ),
  );
}

/** Where a rule for every element is right: the engines that hand nothing down, and high contrast. */
const ASKS_EACH =
  /^@supports not selector\(::scroll-button\(\*\)\)$|\(forced-colors\s*:\s*active\)/;

/**
 * The selectors in a list that name what is marked for every element in a part, as
 * `.chat ::selection` does. Chromium then works out a second style for each of them whenever it styles
 * them: a chat that opened styled 710 elements instead of 261 (December 2026). It hands a highlight's
 * colours down by itself, so there the part alone is enough: `.chat::selection`. The other engines
 * look only at what is marked, so for them the rule for every element stands in
 * `@supports not selector(::scroll-button(*))`.
 */
export function highlightsAll(selector) {
  return splitTop(selector).filter((one) => {
    const compounds = compoundsOf(one);
    return (
      compounds.length > 1 &&
      /^\*?::(?:selection|highlight\(|target-text|spelling-error|grammar-error)/.test(
        compounds.at(-1) ?? "",
      )
    );
  });
}

/**
 * The selectors in a list that name a pseudo-element inside `:is()`, `:where()`, `:not()` or `:has()`,
 * where none is allowed. The browser leaves that choice out without a word and keeps the others:
 * `:is(*, ::before)` never reached a ::before, so a sidebar's rows went on fading while the rest of the
 * page was held still for another look (December 2026).
 */
export function pseudoInside(selector) {
  return splitTop(selector).filter((one) =>
    [...one.matchAll(/(?<!:):(?:is|where|not|has)\(/g)].some(({ 0: group, index }) => {
      const from = index + group.length;
      let end = from;
      for (let depth = 1; depth > 0 && end < one.length; end++)
        depth += one[end] === "(" ? 1 : one[end] === ")" ? -1 : 0;
      return one.slice(from, end - 1).includes("::");
    }),
  );
}

/** Whether a selector list styles only text areas, which are as tall as their lines. */
export function stylesTextArea(selector) {
  const subjects = subjectsOf(selector);
  return subjects.length > 0 && subjects.every((subject) => /textarea/i.test(subject));
}

/**
 * What breaks a theme in one declaration: a raw colour, a soft shadow, an off-scale control, a
 * height off the scale.
 */
function themeProblems(property, value, selector) {
  const problems = [];
  const bare = withoutVars(value);
  if (HEX.test(value)) problems.push("raw hex colour; use a --g-* colour token");
  else if (COLOUR_FUNCTION.test(bare.replace(/color-mix\(/gi, "(")))
    problems.push("raw colour function; use a --g-* colour token (color-mix of tokens passes)");
  else if (
    (COLOUR_PROPERTY.test(property) || property.startsWith("--")) &&
    !/url\(/i.test(value) &&
    NAMED_COLOUR.test(bare)
  )
    problems.push("named colour; use a --g-* colour token");
  if (GROUND.test(property) && TINTED.test(value))
    problems.push(
      "a tinted ground; a fill is a plain grey (var(--g-card), var(--g-glass-control), var(--g-chosen)), and a colour stands by itself: a dot, a word, a line",
    );
  if (property === "box-shadow") {
    for (const layer of splitTop(value)) {
      if (/^(?:none|inherit|initial|unset)$/.test(layer) || SHADOW_TOKEN.test(layer)) continue;
      const lengths = [
        ...withoutVars(layer).matchAll(/(?<![\w-])-?\d*\.?\d+(?:px|rem|em)?(?![\w%-])/g),
      ];
      const blur = lengths[2] ? Number.parseFloat(lengths[2][0]) : 0;
      if (blur !== 0)
        problems.push(`a soft shadow (${layer}); use var(--g-shadow-*) or a hairline ring`);
      else if (lengths.length === 0)
        problems.push(`box-shadow ${layer} is not a shadow token; use var(--g-shadow-*)`);
    }
  }
  const control = property === "--g-button-h" || (HEIGHT.test(property) && stylesControl(selector));
  if (control && !CONTROL_HEIGHT.test(value.trim()))
    problems.push(
      `${property}: ${value.trim()} on a control; use var(--g-control-sm), var(--g-control) or var(--g-control-lg) (24, 28, 32px)`,
    );
  else if (HEIGHT.test(property) && !stylesTextArea(selector)) {
    for (const [, number, unit] of bare.matchAll(LENGTH)) {
      const size = Number(number);
      if (unit !== "px" || size < SCALE_BAND[0] || size > SCALE_BAND[1]) continue;
      problems.push(
        `${property}: ${number}px; a height from ${SCALE_BAND[0]} to ${SCALE_BAND[1]}px is one of the scale's: use a control's (var(--g-control-sm), var(--g-control), var(--g-control-lg)), a row's (var(--g-row), -tall, -plain, -card, -tile), var(--g-tile), var(--g-tile-sm), var(--g-tab), var(--g-band) or var(--g-band-window), or a sum of one and the spacing steps`,
      );
    }
  }
  return problems;
}

/** Whether an allowlist entry covers a declaration (or a line) in a file. */
function allowedBy(allowlist, file, text) {
  return allowlist.find(
    (entry) => entry.file === file && (!entry.fragment || text.includes(entry.fragment)),
  );
}

/** The website's stylesheets, from the repository's root. */
const SITE_STYLES = "apps/web/app/styles";
/** Only the illustrations reproduce the desktop at a different scale. */
const SITE_DRAWINGS = new Set(["mock.css", "phone.css", "scenes.css"]);

/** Remote uses the desktop type scale, with a 16px input to keep mobile Safari from zooming.
 * Keep its existing touch insets and safe-area calculations on the same scale. */
const REMOTE_SPACE = new Set([
  0, 1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 14, 16, 18, 20, 22, 24, 28, 36, 48, 96,
]);
function remoteScaleProblems(property, value) {
  const plain = value.trim();
  if (SPACING.test(property)) {
    const problems = [];
    for (const [, number, unit] of withoutVars(value).matchAll(LENGTH)) {
      if (unit !== "px" || !REMOTE_SPACE.has(Math.abs(Number(number))))
        problems.push(`${number}${unit} in ${property}; use a --g-space-* step`);
    }
    return problems;
  }
  if (property === "font-size")
    return /^(?:inherit|var\(--(?:g-text-[\w-]+|remote-text)\)|\d*\.?\d+em|(?:12|13|14|16)px)$/.test(
      plain,
    )
      ? []
      : [`font-size ${plain}; use a --g-text-* size`];
  if (property === "line-height")
    return /^(?:inherit|normal|var\(--(?:g-leading-[\w-]+|remote-leading)\)|(?:16|18|20|21|22|24)px)$/.test(
      plain,
    )
      ? []
      : [`line-height ${plain}; use a --g-leading-* height`];
  if (property === "font-weight")
    return /^(?:inherit|var\(--g-weight-(?:regular|medium|semibold)\))$/.test(plain)
      ? []
      : [`font-weight ${plain}; use a --g-weight-* token`];
  return siteScaleProblems(property, value);
}
/** Where the site's palettes are defined: raw colours belong here and nowhere else. */
const SITE_TOKEN_FILE = "base.css";
/** A palette's channels at an alpha: rgb(var(--s-k) / 0.5). */
const CHANNELS_AT_ALPHA = /rgba?\(\s*var\(--[\w-]+\)\s*\/\s*[\d.]+%?\s*\)/gi;

/** What leaves the site's scales in one declaration. */
export function siteScaleProblems(property, value) {
  const problems = [];
  const bare = withoutVars(value);
  const plain = value.trim();
  if (SPACING.test(property)) {
    for (const [, number, unit] of bare.matchAll(LENGTH)) {
      if (Number(number) === 0 || (unit === "px" && Math.abs(Number(number)) === 1)) continue;
      problems.push(`${number}${unit} in ${property}; use a --sp-* step`);
    }
  }
  if (RADIUS.test(property)) {
    for (const [, number, unit] of bare.matchAll(LENGTH)) {
      if (Number(number) === 0) continue;
      problems.push(`${number}${unit} radius; use var(--r), var(--r-pill) or var(--r-xs)`);
    }
  }
  if (property === "font-size" && !/^(?:inherit|var\(--t-\d\)|\d*\.?\d+em)$/.test(plain))
    problems.push(`font-size ${plain}; use a --t-* size`);
  if (property === "line-height" && !/^(?:inherit|normal|var\(--l-\d\))$/.test(plain))
    problems.push(`line-height ${plain}; use the --l-* height of its size`);
  // Two numbers are the weights an @font-face covers; no other rule can hold them.
  if (
    property === "font-weight" &&
    !/^(?:inherit|400|500|var\(--s-heavy\)|\d{3} \d{3})$/.test(plain)
  )
    problems.push(`font-weight ${plain}; the site uses 400, 500 and var(--s-heavy)`);
  return problems;
}

/**
 * A raw colour outside the palettes, or anything that blurs or glows, in one declaration. In a
 * keyframe (`moving`), a blur filter passes: an arrival sharpening out of a blur.
 */
export function sitePaletteProblems(property, value, tokens = false, moving = false) {
  const problems = [];
  const plain = value.trim();
  if (/backdrop-filter$/.test(property) && plain !== "none")
    problems.push("a backdrop filter; nothing on the site blurs");
  else if (/filter$/.test(property) && /drop-shadow\(/i.test(value))
    problems.push("a drop-shadow filter; nothing on the site glows");
  else if (/filter$/.test(property) && /blur\(/i.test(value) && !moving)
    problems.push(
      "a blur filter at rest; nothing on the site rests blurred (an arrival's @keyframes may blur)",
    );
  if (property === "box-shadow" || property === "text-shadow") {
    for (const layer of splitTop(value)) {
      if (/^(?:none|inherit|initial|unset)$/.test(layer)) continue;
      const lengths = [
        ...withoutVars(layer).matchAll(/(?<![\w-])-?\d*\.?\d+(?:px|rem|em)?(?![\w%-])/g),
      ];
      const blur = lengths[2] ? Number.parseFloat(lengths[2][0]) : 0;
      if (blur !== 0)
        problems.push(
          `a soft shadow (${layer}); nothing on the site glows, and a hairline ring passes`,
        );
    }
  }
  if (!tokens && (COLOUR_PROPERTY.test(property) || property.startsWith("--"))) {
    const bare = withoutVars(value.replace(CHANNELS_AT_ALPHA, ""));
    if (
      HEX.test(bare) ||
      COLOUR_FUNCTION.test(bare.replace(/color-mix\(/gi, "(")) ||
      (!/url\(/i.test(value) && NAMED_COLOUR.test(bare))
    )
      problems.push(
        "raw colour; use the site's palette (--s-*) or the drawn app's (--m-*), from base.css",
      );
  }
  return problems;
}

/** The problems in one of the website's sheets, `name` being its file name in the styles folder. */
export function lintSiteSheet(css, name, allowlist = ALLOWLIST) {
  const file = `${SITE_STYLES}/${name}`;
  const scale = name === "remote.css" ? remoteScaleProblems : siteScaleProblems;
  const text = stripComments(css);
  const blocks = blocksOf(text);
  const found = [];
  for (const match of text.matchAll(
    /(?<=[{;]\s*)(-{0,2}[a-zA-Z][\w-]*)\s*:\s*([^;{}]+)(?=[;}])/g,
  )) {
    const [declaration, rawProperty, value] = match;
    const property = rawProperty.toLowerCase();
    const problems = [
      ...(!SITE_DRAWINGS.has(name) && !property.startsWith("--") ? scale(property, value) : []),
      ...sitePaletteProblems(
        property,
        value,
        name === SITE_TOKEN_FILE,
        inKeyframes(blocks, match.index),
      ),
    ];
    if (problems.length === 0) continue;
    const entry = allowedBy(allowlist, file, declaration);
    if (entry) {
      usedEntries.add(entry);
      continue;
    }
    const line = text.slice(0, match.index).split("\n").length;
    for (const problem of problems)
      found.push({ file, line, declaration: declaration.replace(/\s+/g, " ").trim(), problem });
  }
  return found;
}

/** Every problem in the website's sheets. */
export function lintSite(root) {
  const directory = resolve(root, SITE_STYLES);
  if (!existsSync(directory)) return [];
  return readdirSync(directory)
    .filter((name) => name.endsWith(".css"))
    .sort()
    .flatMap((name) => lintSiteSheet(readFileSync(resolve(directory, name), "utf8"), name));
}

/** The entries that covered something, so a stale one can be reported. */
const usedEntries = new Set();

/** Removes var(...) references (with nesting), so token names never read as values. */
function withoutVars(value) {
  let out = value;
  for (;;) {
    const next = out.replace(/var\([^()]*\)/g, "");
    if (next === out) return out;
    out = next;
  }
}

function problemsIn(property, value) {
  const problems = [];
  const bare = withoutVars(value);
  if (SPACING.test(property)) {
    for (const [, number, unit] of bare.matchAll(LENGTH)) {
      if (Number(number) === 0 || (unit === "px" && Math.abs(Number(number)) === 1)) continue;
      problems.push(`${number}${unit} in ${property}; use a --g-space-* token`);
    }
  }
  if (RADIUS.test(property)) {
    for (const [, number, unit] of bare.matchAll(LENGTH)) {
      if (Number(number) === 0) continue;
      problems.push(`${number}${unit} radius; use a --g-radius-* token`);
    }
    for (const [, number] of bare.matchAll(/(?<![\w-])(\d*\.?\d+)%/g)) {
      if (Number(number) === 0 || ROUND.has(Number(number))) continue;
      problems.push(`${number}% radius; use a --g-radius-* token, or 50% for a circle`);
    }
  }
  if (property === "font-size" && !/^(?:inherit|var\(--g-[\w-]+\))$/.test(value.trim())) {
    problems.push(`font-size ${value.trim()}; use a --g-text-* token`);
  }
  if (property === "line-height" && !/^(?:inherit|normal|var\(--g-[\w-]+\))$/.test(value.trim())) {
    problems.push(`line-height ${value.trim()}; use a --g-leading-* token`);
  }
  if (property === "font-weight") {
    const weight = value.trim();
    if (!WEIGHTS.has(weight) && !/^var\(--g-weight-[\w-]+\)$/.test(weight)) {
      problems.push(
        `font-weight ${weight}; use var(--g-weight-regular), -medium or -semibold, which each platform grades`,
      );
    }
  }
  if (/^(?:transition|animation)(?:-duration|-delay)?$/.test(property)) {
    for (const [, number] of bare.matchAll(TIME)) {
      if (Number(number) === 0) continue;
      problems.push(`${number} in ${property}; use a --g-dur-* token`);
    }
  }
  return problems;
}

/**
 * The problems in one stylesheet. `file` is its path relative to apps/desktop/src, with forward
 * slashes, as the allowlist names it.
 */
export function lintStylesheet(css, file, allowlist = ALLOWLIST, { scales = true } = {}) {
  const text = stripComments(css);
  const blocks = blocksOf(text);
  const tokens = TOKEN_FILES.has(file) || TOKEN_FILES.has(`apps/desktop/src/${file}`);
  const found = [];
  for (const match of text.matchAll(
    /(?<=[{;]\s*)(-{0,2}[a-zA-Z][\w-]*)\s*:\s*([^;{}]+)(?=[;}])/g,
  )) {
    const [declaration, rawProperty, value] = match;
    const property = rawProperty.toLowerCase();
    const custom = property.startsWith("--");
    const problems = [
      ...(scales && !custom ? problemsIn(property, value) : []),
      ...(tokens ? [] : themeProblems(property, value, selectorAt(blocks, match.index))),
    ];
    if (problems.length === 0) continue;
    const entry = allowedBy(allowlist, file, declaration);
    if (entry) {
      usedEntries.add(entry);
      continue;
    }
    const line = text.slice(0, match.index).split("\n").length;
    for (const problem of problems) {
      found.push({ file, line, declaration: declaration.replace(/\s+/g, " ").trim(), problem });
    }
  }
  return found;
}

/**
 * A raw colour in a component's inline style: `style={{ color: "#fff" }}`, a style object handed to
 * Object.assign, `.style.color = "..."` or setProperty. Data that happens to be a colour (a
 * project's chosen colour) is not a style and passes.
 */
export function lintInlineColours(source, file, allowlist = ALLOWLIST) {
  const found = [];
  const report = (offset, text) => {
    if (!(HEX.test(text) || COLOUR_FUNCTION.test(text) || NAMED_COLOUR.test(text))) return;
    const entry = allowedBy(allowlist, file, text);
    if (entry) {
      usedEntries.add(entry);
      return;
    }
    found.push({
      file,
      line: source.slice(0, offset).split("\n").length,
      declaration: text.trim(),
      problem: "raw colour in an inline style; use a --g-* colour token (var(--g-...))",
    });
  };
  /** The object literal that opens at `start` (its "{"), to its matching brace. */
  const objectAt = (start) => {
    let depth = 0;
    for (let at = start; at < source.length; at++) {
      if (source[at] === "{") depth++;
      else if (source[at] === "}" && --depth === 0) return source.slice(start, at + 1);
    }
    return source.slice(start);
  };
  const STYLE_OBJECT = /style=\{\{|Object\.assign\([\w.?]*\.style,\s*\{/g;
  for (const match of source.matchAll(STYLE_OBJECT)) {
    const open = match.index + match[0].length - 1;
    const body = objectAt(open);
    for (const entry of body.matchAll(/([\w$"'-]+)\s*:\s*(["'`])([^"'`]*)\2/g)) {
      const property = entry[1].replace(/["']/g, "");
      if (!/color|background|border|outline|fill|stroke|shadow|caret|accent/i.test(property))
        continue;
      report(open + entry.index, `${property}: ${entry[2]}${entry[3]}${entry[2]}`);
    }
  }
  for (const match of source.matchAll(
    /\.style\.(\w*(?:[cC]olor|[bB]ackground|[bB]order|[sS]hadow|fill|stroke)\w*)\s*=\s*(["'`])([^"'`]*)\2/g,
  ))
    report(match.index, match[0]);
  for (const match of source.matchAll(
    /setProperty\(\s*(["'])([\w-]*(?:color|background|border|shadow|fill|stroke)[\w-]*)\1\s*,\s*(["'`])([^"'`]*)\3/g,
  ))
    report(match.index, match[0]);
  return found;
}

/**
 * The shared primitives (packages/ui/src/graphite): their stylesheet is held to the scales and to
 * what breaks a theme, as the app's are, and their components' inline styles to the palette. The
 * token files define the scales, so only their colours' absence elsewhere is checked.
 */
export function lintShared(root) {
  const folder = resolve(root, "packages/ui/src/graphite");
  if (!existsSync(folder)) return [];
  return sources(folder, [".css", ".tsx"]).flatMap((path) => {
    const file = relative(root, path).split(sep).join("/");
    const text = readFileSync(path, "utf8");
    return path.endsWith(".css")
      ? lintStylesheet(text, file, ALLOWLIST, { scales: !TOKEN_FILES.has(file) })
      : lintInlineColours(text, file);
  });
}

/** Raw colours in the desktop app's inline styles. */
export function lintDesktopInline(root) {
  const folder = resolve(root, "apps/desktop/src");
  if (!existsSync(folder)) return [];
  return sources(folder, [".tsx", ".ts"])
    .filter((path) => !/\.test\.tsx?$/.test(path))
    .flatMap((path) =>
      lintInlineColours(readFileSync(path, "utf8"), relative(root, path).split(sep).join("/")),
    );
}

/**
 * What is moved from code without `send` (apps/desktop/src/lib/send.ts), after which Chromium can
 * leave it dead to the pointer and the keyboard. A pseudo-element may go by itself: nothing in it is
 * pressed or read.
 */
export function lintSent(source, file) {
  const found = [];
  for (const call of source.matchAll(/\.animate(?:\?\.)?\(/g)) {
    let end = call.index + call[0].length;
    for (let depth = 1; depth > 0 && end < source.length; end++)
      depth += source[end] === "(" ? 1 : source[end] === ")" ? -1 : 0;
    if (/\bpseudoElement\b/.test(source.slice(call.index, end))) continue;
    found.push({
      file,
      line: source.slice(0, call.index).split("\n").length,
      declaration: source.slice(call.index, end).replace(/\s+/g, " ").slice(0, 100),
      problem: "moved without `send`",
    });
  }
  return found;
}

/** The same in the desktop app. */
export function lintSentIn(root) {
  const folder = resolve(root, "apps/desktop/src");
  if (!existsSync(folder)) return [];
  return sources(folder, [".tsx", ".ts"])
    .filter((path) => !/\.test\.tsx?$/.test(path) && path !== join(folder, "lib", "send.ts"))
    .flatMap((path) =>
      lintSent(readFileSync(path, "utf8"), relative(root, path).split(sep).join("/")),
    );
}

/**
 * The allowlist's entries that covered nothing in this run, in a tree that holds their file: stale,
 * so they must go.
 */
export function staleEntries(root, allowlist = ALLOWLIST) {
  return allowlist.filter(
    (entry) =>
      !usedEntries.has(entry) &&
      (existsSync(resolve(root, entry.file)) ||
        existsSync(resolve(root, "apps/desktop/src", entry.file))),
  );
}

function stylesheets(dir) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...stylesheets(path));
    else if (name.endsWith(".css")) out.push(path);
  }
  return out.sort();
}

/**
 * Every rule of a stylesheet, judged by its selector: `judge` gives the selectors at fault and why. It
 * is told what the rule stands in, `@media` and the like.
 */
function lintSelectors(css, file, judge) {
  const text = stripComments(css);
  const blocks = blocksOf(text);
  const around = (at) =>
    blocks
      .filter(({ open, close, prelude }) => prelude.startsWith("@") && open < at && at < close)
      .map(({ prelude }) => prelude.replace(/\s+/g, " "));
  return blocks
    .filter(({ prelude }) => !prelude.startsWith("@"))
    .flatMap(({ open, prelude }) =>
      judge(prelude, around(open)).map(([selector, problem]) => ({
        file,
        line: text.slice(0, open).split("\n").length,
        declaration: selector.replace(/\s+/g, " "),
        problem,
      })),
    );
}

/** The rules of one stylesheet that ask the page what it holds to style something else. */
export function lintAsking(css, file) {
  return lintSelectors(css, file, (list) =>
    asksPage(list).map((selector) => [
      selector,
      "a :has() on the page itself that styles something else",
    ]),
  );
}

/** The rules of one stylesheet that have Chromium style the whole page for something small. */
export function lintWide(css, file) {
  return lintSelectors(css, file, (list, around) => [
    ...wideAfterHas(list).map((selector) => [
      selector,
      "a :has() before a last part that names no class",
    ]),
    ...highlightsRoot(list).map((selector) => [
      selector,
      "a selection or a highlight that is the root's too",
    ]),
    ...(around.some((condition) => ASKS_EACH.test(condition)) ? [] : highlightsAll(list)).map(
      (selector) => [
        selector,
        "a selection or a highlight for every element, and not for the part",
      ],
    ),
    ...restylesAfter(list).map((selector) => [
      selector,
      "what follows something, and neither is named",
    ]),
  ]);
}

/** The rules of one stylesheet that name something the browser leaves out without a word. */
export function lintUnreached(css, file) {
  return lintSelectors(css, file, (list) =>
    pseudoInside(list).map((selector) => [
      selector,
      "a pseudo-element inside :is(), :where(), :not() or :has()",
    ]),
  );
}

/** An at-rule that asks how high its container is. */
const BY_HEIGHT =
  /^@container\b.*(?<![\w-])(?:(?:min-|max-)?(?:height|block-size)|aspect-ratio|orientation)\b/is;

/**
 * What a container's height takes off the page. Chromium lays a column out twice, first with no height
 * of its own, so for a moment in every layout each such rule applies: what display: none hides then
 * loses its box and gets it back, and every entrance in it plays again. The empty chat's drawing
 * started over with each dictated word that way (owner, 28 December 2026: it "just keeps spamming
 * itself"), and with it the marks of the chats at work in the folded sidebar. What keeps a box plays on.
 */
export function lintReplayed(css, file) {
  const text = stripComments(css);
  return blocksOf(text)
    .filter(({ prelude }) => BY_HEIGHT.test(prelude))
    .flatMap(({ open, close }) =>
      [...text.slice(open, close).matchAll(/(?<=[{;]\s*)display\s*:\s*none\b/gi)].map(
        ({ 0: declaration, index }) => ({
          file,
          line: text.slice(0, open + index).split("\n").length,
          declaration,
          problem: "a container's height takes this off the page, so its entrances play again",
        }),
      ),
    );
}

/*
 * A ring taken away that high contrast misses. Windows' high contrast draws neither fills nor
 * shadows, so there only an outline shows whoever goes by the keyboard where they are. A part whose
 * focus something else shows (a fill, a shadow, the box around it) takes its ring away, and then its
 * sheet gives that focus an outline again: a clear one, which only high contrast draws, or one under
 * `@media (forced-colors: active)`, on the part or on the box around it by
 * `.box:has(.part:focus-visible)` (docs/developing-in-ghost.md, "Looks"). Thirteen fields, the
 * canvas, the edges of three panes and the rows of the menus and of the agents had none
 * (December 2026).
 *
 * `:focus` alone is how a sheet speaks of what a script focuses, a heading or a dialog. No key goes
 * there, so it passes, unless it shows the focus by a fill, a border's colour or a shadow after all.
 */
const RING_TAKEN = /(?:^|;)\s*outline(?:-style)?\s*:\s*(?:none|0)(?![\w.])/;
const RING_GIVEN =
  /(?:^|;)\s*outline(?:-style)?\s*:(?!\s*(?:none|0|unset|initial|inherit)(?![\w.]))/;
const SHOWN =
  /(?:^|;)\s*(?:background|(?:background|border)-color|box-shadow)\s*:(?!\s*(?:none|transparent)\b)/;
const FOCUS = /:focus(?:-visible)?(?![\w-])/;

/** The outer brackets of a selector, `:is()`, `:where()`, `:not()` and `:has()`, and their choices. */
function bracketsOf(selector) {
  const brackets = [];
  for (const { 0: opening, 1: kind, index } of selector.matchAll(/:(is|where|not|has)\(/g)) {
    if (index < (brackets.at(-1)?.end ?? 0)) continue;
    const from = index + opening.length;
    let end = from;
    for (let depth = 1; depth > 0 && end < selector.length; end++)
      depth += selector[end] === "(" ? 1 : selector[end] === ")" ? -1 : 0;
    brackets.push({ kind, start: index, end, choices: splitTop(selector.slice(from, end - 1)) });
  }
  return brackets;
}

/** A selector with each of its brackets as `turn` has it. */
function turned(selector, turn) {
  let out = "";
  let at = 0;
  for (const bracket of bracketsOf(selector)) {
    out += selector.slice(at, bracket.start) + turn(bracket);
    at = bracket.end;
  }
  return out + selector.slice(at);
}

/** The states a selector's last part is in, `:not()` and what `:has()` looks for left out. */
function statesOf(selector) {
  const own = (one) =>
    turned(one, ({ kind, choices }) =>
      kind === "not" || kind === "has" ? "" : `:${kind}(${choices.map(own).join(", ")})`,
    );
  return own(compoundsOf(selector).at(-1) ?? "");
}

/** The part a selector names, in whatever state: `.edge:is(:hover, :focus-visible)` is ".edge". */
function partOf(selector) {
  const part = turned(selector, ({ kind, choices, start, end }) =>
    kind === "not" || kind === "has" || choices.every((one) => /^:/.test(one) || /^\[/.test(one))
      ? ""
      : selector.slice(start, end),
  );
  return part
    .replace(/:(?:focus(?:-visible)?|hover|active)(?![\w-])/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/** What a box asks after: the parts whose focus `:has()` looks for in a selector's last part. */
function heldBy(selector) {
  return bracketsOf(compoundsOf(selector).at(-1) ?? "").flatMap(({ kind, choices }) =>
    kind === "has"
      ? choices
          .filter((one) => FOCUS.test(statesOf(one)))
          .map((one) => compoundsOf(partOf(one)).at(-1) ?? "")
      : choices.flatMap(heldBy),
  );
}

/** Whether a box shows a part's focus: by the part's name, or, for a tag alone, by standing round it. */
const isHeld = (part, boxes) => {
  const last = compoundsOf(part).at(-1) ?? "";
  const asking = boxes.filter((box) => heldBy(box).includes(last)).flatMap(waysOf);
  return /^[a-z]/.test(last)
    ? waysOf(part).every(({ around }) =>
        asking.some(({ asked }) =>
          asked.every((one) => one.startsWith(":has(") || around.includes(one)),
        ),
      )
    : asking.length > 0;
};

/** The parts of one stylesheet that take their ring away and leave high contrast none. */
export function lintRingless(css, file, allowlist = ALLOWLIST) {
  const text = stripComments(css);
  const sheet = file.replace(/^apps\/desktop\/src\//, "");
  const rules = blocksOf(text)
    .filter(({ prelude }) => !prelude.startsWith("@"))
    .flatMap(({ open, close, prelude }) => {
      const line = text.slice(0, open).split("\n").length;
      const body = text.slice(open + 1, close).replace(/[^;{}]*\{[^{}]*\}/g, "");
      return splitTop(prelude.replace(/\s+/g, " ")).map((selector) => ({ selector, line, body }));
    });
  const given = rules.filter(({ body }) => RING_GIVEN.test(body)).map(({ selector }) => selector);
  const ringed = new Set(given.filter((one) => FOCUS.test(statesOf(one))).map(partOf));
  return rules
    .filter(({ selector, body }) => {
      if (!RING_TAKEN.test(body) || selector.includes("::")) return false;
      const states = statesOf(selector);
      if (/:focus(?![\w-])/.test(states) && !SHOWN.test(body)) return false;
      const part = partOf(selector);
      if (ringed.has(part) || isHeld(part, given)) return false;
      // The whole selector: ".tour" is no exception for what stands inside the tour.
      const entry = allowlist.find((one) => one.file === sheet && one.fragment === selector);
      if (entry) usedEntries.add(entry);
      return !entry;
    })
    .map(({ selector, line }) => ({
      file,
      line,
      declaration: selector,
      problem: "its focus ring is taken away and high contrast gets none",
    }));
}

/*
 * What high contrast leaves unsaid. It draws no shadow and no fill of ours either, so the edge of a
 * menu, the row that is chosen and the dot of a chat are gone there. A sheet says them again under
 * `@media (forced-colors: active)`, mostly by a name more on a list that is there already
 * (docs/developing-in-ghost.md, "Looks"):
 *
 * - a part whose edge is a shadow (a ring, a hairline, a token that holds one) takes a line: the
 *   lists are at the ends of graphite.css and shell.css, and in the website's own sheets. A line it
 *   has in one place, in one state or in a wide window is none in another;
 * - what paints --g-chosen or wears its rim is in a state on the one list of what is chosen, in
 *   graphite.css, or has a line or a ground for that very state: one it always has says nothing;
 * - an element filled with an ink or a tone is among the marks. A pseudo-element always is;
 * - what waits or failed has a shape for that very state, for there is no amber and no red;
 * - words on a fill of the accent, which is painted, keep both inks (forced-color-adjust: none).
 *
 * Until December 2026 it drew no switch, no chosen row and no edge of a menu, a dialog or a card.
 */
const FORCED = /^\(forced-colors\s*:\s*active\)$/;
/** Drawings keep their own colours there: a theme's window, the tour's scenes, the app on the site. */
const DRAWN = new Set([
  "apps/desktop/src/components/settings/theme-window.css",
  "apps/desktop/src/components/tour/scenes/scenes.css",
  "apps/desktop/src/components/whatsNew/new-look.css",
  ...Array.from(SITE_DRAWINGS, (name) => `${SITE_STYLES}/${name}`),
]);
/** A layer of a shadow that is an edge: a ring, or a line along one side. */
const EDGE = /^(?:inset )?(?:0 0 0 [\d.]+px|(?:0 -?[\d.]+px|-?[\d.]+px 0)(?: 0){0,2}) (?!-?[\d.])/;
/** An edge in the colour behind the part only cuts it out, a highlight is none, a pane has its line. */
const NO_EDGE = /var\(--(?:g-(?:window|bg)|ui-pane-(?:fill|rim[\w-]*))\)/;
/** The inks and the tones, which high contrast takes from an element's fill (tokens.css, its end). */
const INKED =
  /(?:^|;)\s*background(?:-color)?\s*:\s*var\(--g-(?:fg-\d|volt|green|warning|red)\)\s*(?:;|$)/;
/** The ink of the words around it, which it takes from a pseudo-element's fill too. */
const WORDED = /(?:^|;)\s*background(?:-color)?\s*:\s*currentcolor\s*(?:;|$)/i;
/** A mark in the tone of what waits or failed. A meter's is how far it is, which its length says. */
const TONED = /(?:^|;)\s*(?:background(?:-color)?|fill)\s*:\s*var\(--g-(?:warning|red)(?:-line)?\)/;
const METER = /\.g-meter(?![\w-])/;
/** Words on a fill that it paints, for the tokens hold the system's own mark (tokens.css, its end). */
const PAINTED = /(?:^|;)\s*background(?:-color)?\s*:\s*var\(--g-(?:primary|accent|accent-line)\)/;
const WORDS = /(?:^|;)\s*color\s*:/;
const CHOSEN = /(?:^|;)\s*background(?:-color)?\s*:\s*var\(--g-chosen\)/;
const LINED =
  /(?:^|;)\s*(?:outline|border(?:-(?:top|right|bottom|left|block|inline))?)\s*:(?!\s*(?:0|none|unset|initial|inherit)(?![\w.]))/;
/** How a sheet says a mark there: a ground, the inks as marks, or leave to keep its own colours. */
const MARKED =
  /(?:^|;)\s*(?:background(?:-color)?|--g-(?:fg-\d|volt|green|warning|red)|forced-color-adjust)\s*:/;
const KEPT = /(?:^|;)\s*forced-color-adjust\s*:\s*none\b/;
const PASSING = /:(?:focus(?:-visible|-within)?|hover|active)(?![\w-])/;

/**
 * Every way through a selector, its `:is()` and `:where()` laid out: what its last part asks for,
 * what `:not()` says it is not, and what the parts around it ask for.
 */
function waysOf(selector) {
  const compounds = compoundsOf(selector);
  const last = compounds.pop() ?? "";
  let ways = [{ asked: [], not: [], around: [] }];
  const each = (more) => {
    ways = ways.flatMap((way) =>
      more.map(({ asked = [], not = [], around = [] }) => ({
        asked: [...way.asked, ...asked],
        not: [...way.not, ...not],
        around: [...way.around, ...around],
      })),
    );
  };
  const outside = ({ asked, not, around }) => ({
    asked: [],
    not: not.map(outside),
    around: [...around, ...asked],
  });
  for (const one of compounds) each(waysOf(one).map(outside));
  const own = turned(last, ({ kind, start, end, choices }) => {
    if (kind === "has") each([{ asked: [last.slice(start, end)] }]);
    else if (kind === "not") each([{ not: choices.flatMap(waysOf) }]);
    else each(choices.flatMap(waysOf));
    return "";
  }).match(/::?[\w-]+(?:\([^)]*\))?|[.#][\w-]+|\[[^\]]*\]|^[a-z][\w-]*/g);
  return ways.map((way) => ({ ...way, asked: [...(own ?? []), ...way.asked] }));
}

const pseudoOf = ({ asked }) => asked.find((one) => one.startsWith("::"));

/** Whether a part has something asked of it: `[aria-current]` is asked of `[aria-current="page"]`. */
const has = (parts, asked) =>
  parts.includes(asked) || parts.some((one) => one.startsWith(`${asked.slice(0, -1)}=`));

/**
 * Whether an entry of a list names a part wherever and whenever it is drawn: the part has all that
 * the entry asks for, stands in all that the entry stands in, is none of what `:not()` leaves out,
 * and is drawn only while the entry's own conditions hold. What is chosen is filled whole, whichever
 * of its pseudo-elements paints it otherwise.
 */
const names = (entry, way) =>
  (entry.asked.length > 0 || way.asked.length === 0) &&
  (entry.whole || pseudoOf(entry) === pseudoOf(way)) &&
  entry.asked.every((one) => has(way.asked, one)) &&
  entry.around.every((one) => one === ":root" || has(way.around, one)) &&
  entry.when.every((one) => way.when.includes(one)) &&
  !entry.not.some(
    ({ asked, around }) =>
      asked.every((one) => has(way.asked, one)) && around.every((one) => has(way.around, one)),
  );

const isState = (one) => /^(?:\[|:(?!:|root\b))/.test(one);

/**
 * Whether an entry is for the very state a part is told by: it asks for each of its names and states,
 * or, where the part has no state of its own, for the states of what it stands in.
 */
const tells = (entry, way) =>
  names(entry, way) &&
  [...way.asked, ...(way.asked.some(isState) ? [] : way.around.filter(isState))].every(
    (one) => /^[a-z]/.test(one) || [...entry.asked, ...entry.around].includes(one),
  );

/**
 * The rules of one stylesheet, one for each selector: whether high contrast alone reads it, and the
 * other conditions it stands under, `(min-width: 1200px)` for instance.
 */
function rulesOf({ css, file }) {
  const text = stripComments(css);
  const blocks = blocksOf(text);
  return blocks
    .filter(({ prelude, open }) => !prelude.startsWith("@") && !inKeyframes(blocks, open))
    .flatMap(({ open, close, prelude }) => {
      const line = text.slice(0, open).split("\n").length;
      const body = text.slice(open + 1, close).replace(/[^;{}]*\{[^{}]*\}/g, "");
      const conditions = blocks
        .filter((block) => block.open < open && open < block.close && block.prelude[0] === "@")
        .flatMap((block) =>
          block.prelude
            .replace(/^@[\w-]+\s*|\s+/g, " ")
            .trim()
            .split(" and "),
        );
      return splitTop(prelude.replace(/\s+/g, " ")).map((selector) => ({
        file,
        line,
        selector,
        body: body.replace(/\s+/g, " "),
        forced: conditions.some((one) => FORCED.test(one)),
        when: conditions.filter((one) => !FORCED.test(one)),
      }));
    });
}

/** What the sheets of one page, `{ file, css }` each, leave unsaid in high contrast. */
export function lintUnsaid(sheets, allowlist = ALLOWLIST) {
  const rules = sheets.flatMap(rulesOf);
  const list = (pick, whole = false) =>
    rules
      .filter(pick)
      .flatMap(({ selector, when }) =>
        waysOf(selector).map((entry) => ({ ...entry, when, whole })),
      );
  const kept = list(({ forced, body }) => forced && KEPT.test(body));
  const lines = [
    ...kept,
    ...list(({ selector, body }) => LINED.test(body) && !PASSING.test(selector)),
  ];
  const marks = list(({ forced, body }) => forced && MARKED.test(body));
  const choices = list(({ forced, body }) => forced && /--g-chosen\s*:/.test(body), true);
  const filled = list(({ forced, body }) => forced && /(?:^|;)\s*background/.test(body));
  const said = [...filled, ...list(({ forced, body }) => forced && LINED.test(body))];
  const shapes = [...said, ...list(({ forced, body }) => forced && /clip-path\s*:/.test(body))];

  // The tokens that hold an edge, and those that hold one of these.
  const tokens = rules.flatMap(({ body }) => [...body.matchAll(/(--[\w-]+)\s*:\s*([^;]+)/g)]);
  const edged = new Set();
  const drawsEdge = (value) =>
    splitTop(value).some(
      (layer) =>
        (EDGE.test(layer) && !NO_EDGE.test(layer)) ||
        edged.has(/^var\((--[\w-]+)\)$/.exec(layer)?.[1] ?? ""),
    );
  for (let found = -1; found !== edged.size; ) {
    found = edged.size;
    for (const [, name, value] of tokens) if (drawsEdge(value)) edged.add(name);
  }

  return rules.flatMap(({ file, line, selector, body, forced, when }) => {
    if (forced || DRAWN.has(file) || PASSING.test(selector)) return [];
    const missing = (entries, says = names, part = selector) =>
      waysOf(part).some((way) => !entries.some((entry) => says(entry, { ...way, when })));
    // What is chosen is on the one list, with all that stands in it.
    const compounds = compoundsOf(selector);
    const parts = compounds.map((_, at) => compounds.slice(0, at + 1).join(" "));
    if (parts.some((part) => !missing(choices, names, part))) return [];
    const element = !selector.includes("::");
    const shadow = /(?:^|;)\s*box-shadow\s*:\s*([^;]+)/.exec(body)?.[1] ?? "";
    const problem = [
      [
        drawsEdge(shadow) && missing(lines),
        "an edge that is only a shadow, which high contrast does not draw",
      ],
      [
        (CHOSEN.test(body) || shadow.includes("var(--g-chosen-rim)")) && missing(said, tells),
        "a choice that is only a fill, which high contrast does not know as one",
      ],
      [
        (INKED.test(body) && element && missing(marks)) || (WORDED.test(body) && missing(filled)),
        "a mark that is only a fill, which high contrast paints over",
      ],
      [
        TONED.test(body) && !METER.test(selector) && missing(shapes, tells),
        "a tone that only its colour tells, and high contrast has no such colour",
      ],
      [
        PAINTED.test(body) && WORDS.test(body) && element && missing(kept),
        "words on a fill that high contrast paints, in an ink that it takes away",
      ],
    ].find(([unsaid]) => unsaid)?.[1];
    if (!problem) return [];
    const sheet = file.replace(/^apps\/desktop\/src\//, "");
    const draws = (by) =>
      rules.some((one) => one.selector === by && one.forced && LINED.test(one.body));
    const entry = allowlist.find(
      (one) => one.file === sheet && one.fragment === selector && (!one.by || draws(one.by)),
    );
    if (entry) usedEntries.add(entry);
    return entry ? [] : [{ file, line, declaration: selector, problem }];
  });
}

/** The stylesheets under some folders of the repository, each named from its root. */
const sheetsIn = (root, folders) =>
  folders
    .map((folder) => resolve(root, folder))
    .filter((folder) => existsSync(folder))
    .flatMap((folder) => stylesheets(folder))
    .map((path) => ({
      file: relative(root, path).split(sep).join("/"),
      css: readFileSync(path, "utf8"),
    }));

/** One of these over every stylesheet under some folders of the repository. */
const lintRulesIn = (root, folders, lint) =>
  sheetsIn(root, folders).flatMap(({ css, file }) => lint(css, file));

/**
 * What styles far more than what changed: the whole page for a part, in the desktop app and the shared
 * primitives, and there and on the website what is asked of the page itself.
 */
export const lintWideIn = (root) => [
  ...lintRulesIn(root, ["apps/desktop/src", "packages/ui/src"], lintWide),
  ...lintRulesIn(root, ["apps/desktop/src", "packages/ui/src", "apps/web/app"], lintAsking),
];

/** What a container's height takes off the page, in the app, the shared primitives and the website. */
export const lintReplayedIn = (root) =>
  lintRulesIn(root, ["apps/desktop/src", "packages/ui/src", "apps/web/app"], lintReplayed);

/** What reaches nothing, in the app, the shared primitives and the website. */
export const lintUnreachedIn = (root) =>
  lintRulesIn(root, ["apps/desktop/src", "packages/ui/src", "apps/web/app"], lintUnreached);

/** Whose focus high contrast does not show, in the app, the shared primitives and the website. */
export const lintRinglessIn = (root) =>
  lintRulesIn(root, ["apps/desktop/src", "packages/ui/src", "apps/web/app"], lintRingless);

/** What high contrast leaves unsaid in the app, and on the website, which wears the shared parts. */
export const lintUnsaidIn = (root) => [
  ...lintUnsaid(sheetsIn(root, ["apps/desktop/src", "packages/ui/src"])),
  ...lintUnsaid(sheetsIn(root, ["apps/web/app", "packages/ui/src"])).filter(({ file }) =>
    file.startsWith("apps/web/"),
  ),
];

/** Lints every stylesheet under <root>/apps/desktop/src and returns the problems. */
export function lintDesktop(root) {
  const source = resolve(root, "apps/desktop/src");
  return stylesheets(source).flatMap((path) =>
    lintStylesheet(readFileSync(path, "utf8"), relative(source, path).split(sep).join("/")),
  );
}

/*
 * No eyebrows, ever (owner, 1 November 2026): no small label above a heading or a section on the
 * website or in the app. The checks catch the shapes eyebrows take in code:
 *
 * - uppercase text (a first letter capitalised with ::first-letter is a different thing);
 * - a class named for one: eyebrow, kicker, overline;
 * - a label generated by CSS that shouts (content with a run of capitals, like "AURACODE / ...").
 */
const EYEBROW_CLASS = /\b[\w-]*(?:eyebrow|kicker|overline)[\w-]*\b/i;
const SHOUTING = /content\s*:\s*(["'])[^"']*[A-Z]{3,}[^"']*\1/;

/** The eyebrow problems in one stylesheet or component source, by line. */
export function lintEyebrows(text, file) {
  const found = [];
  const lines = stripComments(text).split("\n");
  lines.forEach((line, index) => {
    const at = { file, line: index + 1, declaration: line.trim() };
    if (/text-transform\s*:\s*uppercase/i.test(line)) {
      const opening = lines
        .slice(0, index + 1)
        .reverse()
        .find((candidate) => candidate.includes("{"));
      if (!opening?.includes("::first-letter")) found.push({ ...at, problem: "uppercase text" });
    }
    const named = line.match(EYEBROW_CLASS);
    if (named && /class|\.|:is|:where/.test(line))
      found.push({ ...at, problem: `"${named[0]}" names an eyebrow` });
    if (SHOUTING.test(line)) found.push({ ...at, problem: "a generated uppercase label" });
  });
  return found;
}

function sources(dir, extensions) {
  const out = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (name === "node_modules" || name === "build" || name === "dist") continue;
    if (statSync(path).isDirectory()) out.push(...sources(path, extensions));
    else if (extensions.some((extension) => name.endsWith(extension))) out.push(path);
  }
  return out.sort();
}

/** Every eyebrow in the website, the desktop app and the shared primitives. */
export function lintEyebrowsIn(root) {
  const roots = ["apps/web/app", "apps/desktop/src", "packages/ui/src/graphite"];
  return roots
    .map((folder) => resolve(root, folder))
    .filter((folder) => existsSync(folder))
    .flatMap((folder) =>
      sources(folder, [".css", ".tsx"]).flatMap((path) =>
        lintEyebrows(readFileSync(path, "utf8"), relative(root, path).split(sep).join("/")),
      ),
    );
}

/*
 * A custom property that nothing defines. `var(--x)` with no fallback is then invalid at the
 * moment the browser computes the value, and the whole declaration falls back to nothing: a
 * padding of two tokens loses both when one of them is misspelt. A reference with a fallback
 * (`var(--x, 0px)`) is a deliberate "may be unset" and passes.
 */
const DEFINITION = /(--[a-zA-Z0-9_-]+)\s*:/g;
const NAMED_IN_SCRIPT = /["'`](--[a-zA-Z0-9_-]+)["'`]/g;
const BARE_REFERENCE = /var\(\s*(--[a-zA-Z0-9_-]+)\s*\)/g;

/** The custom properties a stylesheet defines, or a script names (an inline style, setProperty). */
export function definedIn(text, isStylesheet) {
  const source = isStylesheet ? stripComments(text) : text;
  const pattern = isStylesheet ? DEFINITION : NAMED_IN_SCRIPT;
  return [...source.matchAll(pattern)].map((match) => match[1]);
}

/** The references in one stylesheet to a custom property outside `defined`. */
export function lintUndefined(css, file, defined) {
  const found = [];
  stripComments(css)
    .split("\n")
    .forEach((line, index) => {
      for (const [, name] of line.matchAll(BARE_REFERENCE)) {
        if (defined.has(name)) continue;
        found.push({
          file,
          line: index + 1,
          declaration: line.trim(),
          problem: `${name} is defined nowhere, so this declaration is dropped`,
        });
      }
    });
  return found;
}

/*
 * What an older WebKit cannot take, kept out of every sheet. The app runs from macOS 13.3, whose
 * WebKit is 16.4, and the website is read on iPhones as old (docs/developing-in-ghost.md, "Older
 * engines"). Neither shows in the engines the checks run in:
 *
 * - a mix of `currentColor` ends the whole page there, in a shadow, in a gradient and in `color`
 *   itself (a plan's answer had one round its key); the ink's own token is mixed instead;
 * - `round()` of a share of a width, of the window's height or of another `round()` comes to
 *   nothing, or to minus thirty million pixels, up to 18.1 (New chat was blank, a chat stood at the
 *   window's edge). It stands in `@supports (scrollbar-width: thin)`, which came with 18.2, beside
 *   a plain measure for the rest. A multiple of a plain length (the site's --pt) is rounded right;
 * - a colour that fades to `transparent` goes through black in WebKitGTK before 2.46, and leaves a
 *   grey band on white. It ends in 1% of itself instead. A mask has no colour, so its fades may;
 * - a balanced text with a box among its words, a link or a button, gets a line too many in 18. In
 *   the app any line may have one, so it says `var(--g-balance)`, which knows; the website's pages
 *   are written by hand, and its suite measures them;
 * - `user-select` is read and does nothing in any WebKit yet: it goes by `-webkit-user-select`. The
 *   build writes that name too, but the checks look at pages that are not built. There no word of a
 *   chat could be selected, and a Mac paints no mark of Find on such words either.
 */
const MIXED_INK = /color-mix\([^;{}]*\bcurrentcolor\b/i;
const ROUNDED = /\bround\((?!\s*[\d.]+\s*\*\s*var\(--pt\)\s*,)/i;
const MIX = /color-mix\((?:[^()]|\([^()]*\))*\)/gi;
const FADED = /^(?!-?[\w-]*mask)[^:]+:.*gradient\((?:.*,)?\s*transparent\s*[,)]/is;
const SINCE_18_2 = /^@supports[^{]*\(\s*scrollbar-width\s*:\s*thin\s*\)/i;
const BALANCED = /^text-wrap(?:-style)?\s*:\s*balance\b/i;
const SELECTS = /^user-select\s*:\s*([a-z]+)/i;

/** The declarations of one stylesheet that an older WebKit cannot take. */
export function lintOlder(css, file) {
  const text = stripComments(css);
  const blocks = blocksOf(text);
  const found = [];
  for (const { 0: declaration, index } of text.matchAll(
    /(?<=[{;]\s*)-{0,2}[a-zA-Z][\w-]*\s*:\s*[^;{}]+(?=[;}])/g,
  )) {
    const guarded = () =>
      blocks.some(
        ({ open, close, prelude }) => open < index && index < close && SINCE_18_2.test(prelude),
      );
    /** Whether the rule it stands in says the same under WebKit's own name. */
    const named = (value) => {
      const around = blocks.filter(({ open, close }) => open < index && index < close);
      const rule = around.reduce((inner, block) => (block.open > inner.open ? block : inner));
      return new RegExp(`-webkit-user-select\\s*:\\s*${value}\\b`, "i").test(
        text.slice(rule.open, rule.close),
      );
    };
    const [, selects] = SELECTS.exec(declaration) ?? [];
    const problems = [
      ...(MIXED_INK.test(declaration)
        ? ["a mix of currentColor ends the page in WebKit 16.4"]
        : []),
      ...(ROUNDED.test(declaration) && !guarded()
        ? ["round() outside @supports (scrollbar-width: thin) is nothing before WebKit 18.2"]
        : []),
      ...(FADED.test(declaration.replace(MIX, ""))
        ? ["a fade to transparent goes through black in WebKitGTK before 2.46"]
        : []),
      ...(BALANCED.test(declaration) && !file.startsWith("apps/web/")
        ? ["a balanced text with a link in it is a line too high in WebKit 18: var(--g-balance)"]
        : []),
      ...(selects && !named(selects)
        ? [`WebKit goes by its own name: -webkit-user-select: ${selects} stands beside it`]
        : []),
    ];
    for (const problem of problems)
      found.push({
        file,
        line: text.slice(0, index).split("\n").length,
        declaration: declaration.replace(/\s+/g, " ").trim(),
        problem,
      });
  }
  return found;
}

/** The same in the app, the website and the shared styles. */
export function lintOlderIn(root) {
  return ["apps/desktop/src", "apps/web/app", "packages/ui/src"]
    .map((folder) => resolve(root, folder))
    .filter((folder) => existsSync(folder))
    .flatMap((folder) => stylesheets(folder))
    .flatMap((path) =>
      lintOlder(readFileSync(path, "utf8"), relative(root, path).split(sep).join("/")),
    );
}

/** Every reference to an undefined custom property in the app, the website and the shared styles. */
export function lintUndefinedIn(root) {
  const files = ["apps/desktop/src", "apps/web/app", "packages/ui/src"]
    .map((folder) => resolve(root, folder))
    .filter((folder) => existsSync(folder))
    .flatMap((folder) => sources(folder, [".css", ".ts", ".tsx"]))
    .map((path) => ({ path, text: readFileSync(path, "utf8"), css: path.endsWith(".css") }));
  const defined = new Set(files.flatMap(({ text, css }) => definedIn(text, css)));
  return files
    .filter(({ css }) => css)
    .flatMap(({ path, text }) =>
      lintUndefined(text, relative(root, path).split(sep).join("/"), defined),
    );
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const root = resolve(process.argv[2] ?? process.cwd());
  try {
    const problems = [
      ...lintDesktop(root).map((found) => ({ ...found, file: `apps/desktop/src/${found.file}` })),
      ...lintShared(root),
      ...lintDesktopInline(root),
      ...lintSite(root),
    ];
    if (problems.length === 0) {
      console.log(
        "Desktop stylesheets and the shared primitives use Graphite tokens only: no raw colour, soft shadow, off-scale control or height off the scale. The website's sheets keep to its scales and palettes, and nothing on it rests blurred or glows.",
      );
    } else {
      for (const { file, line, declaration, problem } of problems) {
        console.error(`${file}:${line}: ${problem}\n    ${declaration}`);
      }
      console.error(
        `${problems.length} declaration(s) leave their scales. Use the --g-* tokens in the app (docs/design/visual-language.md, "Ghost" and "Shared foundation") and the site's own in apps/web/app/styles ("Website"), or add a justified entry to ALLOWLIST in .github/scripts/check-styles.mjs.`,
      );
      process.exitCode = 1;
    }
    // Before the allowlist is looked over, which keeps its exceptions too.
    const ringless = lintRinglessIn(root);
    const unsaid = lintUnsaidIn(root);
    const stale = staleEntries(root);
    if (stale.length) {
      for (const entry of stale)
        console.error(
          `ALLOWLIST: ${entry.file}${entry.fragment ? ` "${entry.fragment}"` : ""} covers nothing any more; remove it.`,
        );
      process.exitCode = 1;
    }
    const eyebrows = lintEyebrowsIn(root);
    if (eyebrows.length === 0) {
      console.log("No eyebrows on the website or in the app.");
    } else {
      for (const { file, line, declaration, problem } of eyebrows) {
        console.error(`${file}:${line}: ${problem}\n    ${declaration}`);
      }
      console.error(
        `${eyebrows.length} eyebrow(s) found. Headings stand on their own: no label above a heading or section (docs/design/visual-language.md).`,
      );
      process.exitCode = 1;
    }
    const wide = lintWideIn(root);
    if (wide.length === 0) {
      console.log("No rule styles the page again for a part of it.");
    } else {
      for (const { file, line, declaration, problem } of wide) {
        console.error(`${file}:${line}: ${problem}\n    ${declaration}`);
      }
      console.error(
        `${wide.length} rule(s) have Chromium style the page again for a part of it. After a :has(), let the component that knows the state write it on the element, name the last part's class, or put the :has() in the last part itself (.row > :where(svg:has(~ .g-button))). A selection or a highlight is given to the part that holds the words (.chat-transcript::highlight(found)), and to every element in it only under @supports not selector(::scroll-button(*)). What stands between a part's children is asked of each child (.rows > :where(:not(:first-child))), not of what comes after it (docs/developing-in-ghost.md, "Looks").`,
      );
      process.exitCode = 1;
    }
    const unreached = lintUnreachedIn(root);
    if (unreached.length === 0) {
      console.log("Every rule reaches the pseudo-elements it names.");
    } else {
      for (const { file, line, declaration, problem } of unreached) {
        console.error(`${file}:${line}: ${problem}\n    ${declaration}`);
      }
      console.error(
        `${unreached.length} selector(s) name a pseudo-element where the browser leaves it out. Write it behind the brackets (:is(.row, .tile)::after) or as a selector of its own.`,
      );
      process.exitCode = 1;
    }
    if (ringless.length === 0) {
      console.log("High contrast shows the focus of every part that takes its ring away.");
    } else {
      for (const { file, line, declaration, problem } of ringless) {
        console.error(`${file}:${line}: ${problem}\n    ${declaration}`);
      }
      console.error(
        `${ringless.length} part(s) show nothing to who goes by the keyboard in Windows' high contrast, which draws no fill and no shadow. Give the part, or the box around it by :has(.part:focus-visible), outline: 2px solid transparent; a text field takes its outline under @media (forced-colors: active) (docs/developing-in-ghost.md, "Looks").`,
      );
      process.exitCode = 1;
    }
    if (unsaid.length === 0) {
      console.log("High contrast draws every edge, choice and mark that a shadow or a fill draws.");
    } else {
      for (const { file, line, declaration, problem } of unsaid) {
        console.error(`${file}:${line}: ${problem}\n    ${declaration}`);
      }
      console.error(
        `${unsaid.length} part(s) say something by a shadow or a fill, and Windows' high contrast draws neither. Add the part to the list for its kind under @media (forced-colors: active), at the end of packages/ui/src/graphite/graphite.css, apps/desktop/src/shell.css or, on the website, its own sheet (docs/developing-in-ghost.md, "Looks").`,
      );
      process.exitCode = 1;
    }
    const sent = lintSentIn(root);
    if (sent.length === 0) {
      console.log("Everything the app moves from code goes by `send`.");
    } else {
      for (const { file, line, declaration, problem } of sent) {
        console.error(`${file}:${line}: ${problem}\n    ${declaration}`);
      }
      console.error(
        `${sent.length} part(s) move without \`send\` (apps/desktop/src/lib/send.ts). Chromium can leave a part it moved twice, with a dialog open in between, dead to the pointer and the keyboard: call send(part, frames, timing).`,
      );
      process.exitCode = 1;
    }
    const older = lintOlderIn(root);
    if (older.length === 0) {
      console.log("Nothing in the sheets breaks the oldest WebKit the app and the website run in.");
    } else {
      for (const { file, line, declaration, problem } of older) {
        console.error(`${file}:${line}: ${problem}\n    ${declaration}`);
      }
      console.error(
        `${older.length} declaration(s) break an older WebKit. Mix the ink's own token instead of currentColor, give round() a plain measure beside it, end a fade in 1% of its own colour, and write -webkit-user-select beside user-select (docs/developing-in-ghost.md, "Older engines").`,
      );
      process.exitCode = 1;
    }
    const replayed = lintReplayedIn(root);
    if (replayed.length === 0) {
      console.log("Nothing a container's height hides plays its entrance again.");
    } else {
      for (const { file, line, declaration, problem } of replayed) {
        console.error(`${file}:${line}: ${problem}\n    ${declaration}`);
      }
      console.error(
        `${replayed.length} part(s) start over whenever anything beside them changes. Leave them a box: position: absolute; height: 0; overflow: hidden; visibility: hidden (docs/developing-in-ghost.md, "Looks").`,
      );
      process.exitCode = 1;
    }
    const unset = lintUndefinedIn(root);
    if (unset.length === 0) {
      console.log("Every token a stylesheet uses is defined.");
    } else {
      for (const { file, line, declaration, problem } of unset) {
        console.error(`${file}:${line}: ${problem}\n    ${declaration}`);
      }
      console.error(
        `${unset.length} reference(s) to a token that does not exist. Use a step the scale has (packages/ui/src/graphite/tokens.css), or give the reference a fallback if it may be unset on purpose.`,
      );
      process.exitCode = 1;
    }
  } catch (error) {
    console.error(`Could not check the desktop stylesheets: ${error.message}`);
    process.exitCode = 1;
  }
}
