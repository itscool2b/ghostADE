import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  lintAsking,
  lintReplayed,
  lintRingless,
  lintSent,
  lintStylesheet,
  lintUnreached,
  lintUnsaid,
  lintWide,
} from "./check-styles.mjs";

const script = fileURLToPath(new URL("./check-styles.mjs", import.meta.url));
const problems = (css, file = "shell.css", allowlist) =>
  lintStylesheet(css, file, allowlist).map((found) => found.problem);

test("a stylesheet on Graphite's tokens passes", () => {
  const css = `
    /* #ff0000 in a comment is not a colour. */
    .row {
      --row-indent: 36px;
      margin: 0 calc(var(--g-space-8) * -1);
      padding: var(--g-space-12) var(--g-space-16);
      gap: 1px;
      border-radius: var(--g-radius-10);
      color: var(--g-fg-1);
      font-size: var(--g-text-ui);
      line-height: var(--g-leading-ui);
      font-weight: var(--g-weight-medium);
      transition: color var(--g-dur-fast) cubic-bezier(0.4, 0, 0.2, 1), opacity 0ms;
      animation: spin var(--g-dur-count) steps(1, end) infinite;
    }`;
  assert.deepEqual(problems(css), []);
});

const wide = (css) =>
  lintWide(css, "shell.css").map(({ line, declaration }) => [line, declaration]);

test("what follows a :has() names a class, for every :has() on the page restyles it", () => {
  assert.deepEqual(
    wide(`
    /* .chat:has(> .pane) > * is only written about here. */
    .chat:has(> .pane) > :not(.pane) { visibility: hidden; }
    .notice:where(:has(> .g-button)) > :where(svg), .notice .word { margin: 0; }
    .agent:is(:active, :has(> input:checked))
      > small { color: var(--g-fg-1); }
    @media (hover: hover) { .row:has(.menu) :is(.time, span) { opacity: 0; } }`),
    [
      [3, ".chat:has(> .pane) > :not(.pane)"],
      [4, ".notice:where(:has(> .g-button)) > :where(svg)"],
      [6, ".agent:is(:active, :has(> input:checked)) > small"],
      [7, ".row:has(.menu) :is(.time, span)"],
    ],
  );
  assert.deepEqual(
    wide(`
    .chat[data-covered] > :not(.pane) { visibility: hidden; }
    .notice > :where(svg:has(~ .g-button)) { margin: 0; }
    .agent > input:checked ~ small { color: var(--g-fg-1); }
    .row:has(.menu) :is(.time, .mark) { opacity: 0; }
    .row:has(.menu)::before { opacity: 0; }
    @supports selector(:has(a)) { .row small { opacity: 0; } }`),
    [],
  );
});

test("what follows something names it or itself, for a new row restyles every part of its kind", () => {
  assert.deepEqual(
    wide(`
    /* .rows > * + * is only written about here. */
    .rows > * + * { border-top: 1px solid var(--g-line); }
    .card, .card > * + *::before { content: ""; }
    .head h2 + p, .name, .body :where(.mark, p + ul) { margin: 0; }
    @media (width < 400px) { .rows > *
      ~ :not(.quiet) .word, .rows > :not(.quiet) + ::after { margin: 0; } }`),
    [
      [3, ".rows > * + *"],
      [4, ".card > * + *::before"],
      [5, ".head h2 + p"],
      [5, ".body :where(.mark, p + ul)"],
      [7, ".rows > * ~ :not(.quiet) .word"],
      [7, ".rows > :not(.quiet) + ::after"],
    ],
  );
  assert.deepEqual(
    wide(`
    .rows > :where(:not(:first-child))::before { content: ""; }
    .rows > * + .row, .row + *, .row ~ p, input:checked ~ small { margin: 0; }
    .row:has(> li + li) { margin: calc(1px + var(--g-space-2)); }`),
    [],
  );
});

test("the page itself is not asked what it holds to style something else", () => {
  const asking = (css) =>
    lintAsking(css, "shell.css").map(({ line, declaration }) => [line, declaration]);
  assert.deepEqual(
    asking(`
    :root:has(.row-menu, .side .panel[open]) .tour-home { visibility: hidden; }
    main:has(.btn) + .footer, .page .footer { margin: 0; }
    :is(html, body):has(.remote) > .bar { color: var(--g-fg-1); }
    body[data-open]:has(.menu) .card::after { opacity: 0; }`),
    [
      [2, ":root:has(.row-menu, .side .panel[open]) .tour-home"],
      [3, "main:has(.btn) + .footer"],
      [4, ":is(html, body):has(.remote) > .bar"],
      [5, "body[data-open]:has(.menu) .card::after"],
    ],
  );
  assert.deepEqual(
    asking(`
    body:has(> .page) { overflow: hidden; }
    :is(html, body):has(.remote) { overflow: hidden; }
    :root[data-turn] .card:has(.menu) .time { opacity: 0; }
    .main:has(.menu) .card, .html-view:has(.menu) .card { opacity: 0; }
    .tour[data-away] .tour-home { visibility: hidden; }`),
    [],
  );
});

test("a pseudo-element stands outside the brackets the browser would drop it from", () => {
  const unreached = (css) =>
    lintUnreached(css, "shell.css").map(({ line, declaration }) => [line, declaration]);
  assert.deepEqual(
    unreached(`
    :root[data-turning] :is(*, ::before, ::after) { transition: none; }
    .row, .panel :where(.head, .overlay::backdrop) { animation: none; }
    @media (hover: hover) { .row:not(:is(.a, .b)::after):hover { opacity: 1; } }`),
    [
      [2, ":root[data-turning] :is(*, ::before, ::after)"],
      [3, ".panel :where(.head, .overlay::backdrop)"],
      [4, ".row:not(:is(.a, .b)::after):hover"],
    ],
  );
  assert.deepEqual(
    unreached(`
    /* :is(*, ::before) is only written about here. */
    :root[data-turning] *, :root[data-turning] ::before { transition: none; }
    :is(.row, .tile):not(.open)::after { opacity: 0; }
    .row:has(> .menu)::before { opacity: 0; }
    :root[data-turn]::view-transition-old(root) { animation: none; }
    @supports selector(:is(::before)) { .row { opacity: 0; } }`),
    [],
  );
});

test("what a container's height hides keeps a box, or its entrances play again", () => {
  const replayed = (css) =>
    lintReplayed(css, "shell.css").map(({ line, declaration }) => [line, declaration]);
  assert.deepEqual(
    replayed(`
    @container transcript (height < 267px) { .drawing { display: none; } }
    @container (width > 400px) and (min-height: 20px) { .row { color: red; display:none } }
    @container rail (orientation: landscape) { @media print { .row > b { display: none; } } }`),
    [
      [2, "display: none"],
      [3, "display:none"],
      [4, "display: none"],
    ],
  );
  assert.deepEqual(
    replayed(`
    /* @container (height < 9px) { .row { display: none; } } is only written about here. */
    @container transcript (width < 267px) { .drawing { display: none; } }
    @container line-height-box (width < 267px) { .drawing { display: none; } }
    @media (height < 700px) { .drawing { display: none; } }
    @container transcript (height < 267px) {
      .drawing { position: absolute; height: 0; overflow: hidden; visibility: hidden; }
      .row { display: grid; }
    }`),
    [],
  );
});

test("a focus ring taken away comes back for high contrast, which draws no fill and no shadow", () => {
  const ringless = (css, file = "x.css", allowlist = []) =>
    lintRingless(css, file, allowlist).map(({ line, declaration }) => [line, declaration]);
  assert.deepEqual(
    ringless(`
    /* .note:focus-visible { outline: none; } is only written about here. */
    .field:focus-visible { outline: none; box-shadow: inset 0 0 0 1px var(--g-focus); }
    .edge:is(:hover, :focus-visible, [data-dragging]) { outline: 0; }
    .canvas { overflow: hidden; outline: none; }
    .canvas:focus-visible { box-shadow: inset 0 0 0 2px var(--g-focus); }
    .tile:focus { background-color: var(--g-chosen); outline: none; }
    :is(.search, .find) > input { outline: none; }
    .search:focus-within { outline: 2px solid transparent; }
    .open:focus-visible, .name { outline-style: none; }
    .row:has(> .name) { outline: 1px solid var(--g-line); }
    @media (hover: hover) { .more button:focus-visible { outline: none; } }
    .name-field:focus { border-color: var(--g-focus); outline: none; }
    .canvas:not(:focus-visible) { outline: 1px solid var(--g-line); }`),
    [
      [3, ".field:focus-visible"],
      [4, ".edge:is(:hover, :focus-visible, [data-dragging])"],
      [5, ".canvas"],
      [7, ".tile:focus"],
      [8, ":is(.search, .find) > input"],
      [10, ".open:focus-visible"],
      [10, ".name"],
      [12, ".more button:focus-visible"],
      [13, ".name-field:focus"],
    ],
  );
  assert.deepEqual(
    ringless(`
    /* A clear outline, one for high contrast alone, and either on the box around the part. */
    .edge { outline: none; }
    .edge:is(:hover, :focus-visible) { outline: 2px solid transparent; }
    .field:focus-visible { outline: none; box-shadow: inset 0 0 0 1px var(--g-focus); }
    @media (forced-colors: active) { .field:focus-visible { outline: 2px solid Highlight; } }
    .list .open:focus-visible { outline: none; }
    .row:where(:has(> .open:focus-visible)):not(:active) { outline: 2px solid transparent; }
    :is(.search, .find) > input { outline: none; }
    :is(.search, .find):has(> input:focus-visible) { outline: 2px solid transparent; }
    /* What only a script focuses, or a press, and what has no ring to take. */
    .title:focus, .page:focus:not(:focus-visible) { outline: none; }
    .pane { --pane-outline: none; outline: 0.5px solid var(--g-line); }
    .row::before { outline: none; }`),
    [],
  );
  // A tag alone is in every box: only the one round it shows its focus.
  assert.deepEqual(
    ringless(`
    :is(.search, .find) > input { outline: none; }
    .find:has(> input:focus-visible) { outline: 2px solid transparent; }`),
    [[2, ":is(.search, .find) > input"]],
  );
  // An exception is one whole selector of one sheet.
  const layer = [{ file: "tour.css", fragment: ".tour", reason: "Only a script focuses it." }];
  const tour = ".tour, .tour-next { outline: none; }";
  assert.deepEqual(ringless(tour, "apps/desktop/src/tour.css", layer), [[1, ".tour-next"]]);
  assert.deepEqual(ringless(tour, "apps/desktop/src/chat.css", layer), [
    [1, ".tour"],
    [1, ".tour-next"],
  ]);
});

const UNSAID = {
  edge: /^an edge/,
  choice: /^a choice/,
  mark: /^a mark/,
  tone: /^a tone/,
  words: /^words/,
};
const unsaid = (css, file = "apps/desktop/src/shell.css", allowlist = []) =>
  lintUnsaid([{ file, css }], allowlist).map(({ line, declaration, problem }) => [
    line,
    declaration,
    Object.keys(UNSAID).find((kind) => UNSAID[kind].test(problem)),
  ]);
const forced = (css) => `@media (forced-colors: active) { ${css} }`;

test("what a shadow or a fill says is said for high contrast too, which draws neither", () => {
  assert.deepEqual(
    unsaid(`
    /* .note { box-shadow: 0 0 0 1px var(--g-line); } is only written about here. */
    :root { --pop: 0 0 0 1px var(--g-line), 0 8px 24px rgb(0 0 0 / 0.2); }
    .menu { border: 0; box-shadow: var(--pop); }
    .card, .tip::after { box-shadow: inset 0 0 0 1px var(--g-glass-rim); }
    .list > li + li { box-shadow: inset 0 1px var(--g-line); }
    .row[data-open] { background-color: var(--g-chosen); }
    .tab[aria-selected="true"]::before { background-color: var(--g-chosen); }
    .dot[data-tone="on"] { background-color: var(--g-green); }
    .sign::before { background: currentColor; }`),
    [
      [4, ".menu", "edge"],
      [5, ".card", "edge"],
      [5, ".tip::after", "edge"],
      [6, ".list > li + li", "edge"],
      [7, ".row[data-open]", "choice"],
      [8, '.tab[aria-selected="true"]::before', "choice"],
      [9, '.dot[data-tone="on"]', "mark"],
      [10, ".sign::before", "mark"],
    ],
  );
  assert.deepEqual(
    unsaid(`
    /* A line of its own, one for high contrast alone, and a part that keeps its colours there. */
    .card { border: 1px solid var(--g-line); box-shadow: 0 0 0 1px var(--g-line); }
    .menu, .tip::after, .list > li + li { box-shadow: 0 0 0 1px var(--g-line); }
    .picture { box-shadow: 0 0 0 1px var(--g-line); }
    ${forced(`:where(.menu, .bar), .tip::after { outline: 1px solid CanvasText; }
      .list > li + li { border-top: 1px solid CanvasText; }
      .picture { forced-color-adjust: none; }`)}
    /* The one list of what is chosen fills the whole part, whichever of its layers paints it. */
    .tab[aria-selected="true"]::before, .row[data-open] { background-color: var(--g-chosen); }
    .tab[aria-selected="true"] { box-shadow: 0 0 0 1px var(--g-chosen-rim); }
    ${forced('[aria-selected="true"], .row[data-open] { --g-chosen: Highlight; }')}
    /* A mark takes the system's ink; a pseudo-element's does by itself, but for its words' own. */
    .dot[data-tone="on"], .bar::before { background-color: var(--g-green); }
    .sign::before { background: currentColor; }
    ${forced(".dot { --g-green: CanvasText; } .sign::before { background: CanvasText; }")}
    /* No edge: a glow, a cut in the colour behind it, and what only the pointer or the focus draws. */
    .glow { box-shadow: 0 8px 24px var(--g-line); }
    .cut { box-shadow: 0 0 0 2px var(--g-window); }
    .bare:hover, .bare:focus-visible { box-shadow: 0 0 0 1px var(--g-line); }`),
    [],
  );

  // A line on a part is none on its ::after, and one that comes in one state is none in another.
  assert.deepEqual(
    unsaid(`.tip::after, .item { box-shadow: 0 0 0 1px var(--g-line); }
    ${forced(".tip, .item[data-open] { outline: 1px solid CanvasText; }")}`),
    [
      [1, ".tip::after", "edge"],
      [1, ".item", "edge"],
    ],
  );
  // The website wears the shared parts, and its drawing of the app keeps its own colours.
  const drawn = ".app { box-shadow: 0 0 0 1px var(--g-line); }";
  assert.deepEqual(unsaid(drawn, "apps/web/app/styles/mock.css"), []);
  assert.deepEqual(unsaid(drawn, "apps/web/app/styles/home.css"), [[1, ".app", "edge"]]);
  // An exception is one whole selector of one sheet.
  const why = [{ file: "shell.css", fragment: ".app", reason: "Its parent draws the edge." }];
  assert.deepEqual(unsaid(drawn, "apps/desktop/src/shell.css", why), []);
  assert.deepEqual(unsaid(drawn, "apps/desktop/src/chat.css", why), [[1, ".app", "edge"]]);
});

test("in high contrast a choice is said by a line of its own, not by one that is always there", () => {
  const card = `.card { box-shadow: 0 0 0 1px var(--g-line); }
    .card:has(input:checked) { background-color: var(--g-chosen); }`;
  const choice = [2, ".card:has(input:checked)", "choice"];
  assert.deepEqual(unsaid(card), [[1, ".card", "edge"], choice]);
  const line = "{ outline: 1px solid CanvasText; }";
  assert.deepEqual(unsaid(card + forced(`.card ${line}`)), [choice]);
  assert.deepEqual(unsaid(card + forced(`.card:not(:has(input:checked)) ${line}`)), [choice]);
  assert.deepEqual(unsaid(card + forced(`.card, .card:has(input:checked) ${line}`)), []);
  const list = ".card:has(input:checked) { --g-chosen: Highlight; }";
  assert.deepEqual(unsaid(card + forced(`.card ${line} ${list}`)), []);
  // Its rim says the same.
  const lane = ".lane, .lane[data-now] { box-shadow: 0 0 0 1px var(--g-chosen-rim); }";
  assert.deepEqual(unsaid(lane + forced(`.lane[data-now] ${line} .lane ${line}`)), []);
  assert.deepEqual(unsaid(lane + forced(`.lane ${line}`)), [[1, ".lane[data-now]", "choice"]]);
});

test("in high contrast a line in one place, state or window is none in another", () => {
  const edge = (selector) => `${selector} { box-shadow: 0 0 0 1px var(--g-line); }`;
  const line = (selector) => `${selector} { outline: 1px solid CanvasText; }`;
  const wide = (css) => `@media (min-width: 1200px) { ${css} }`;
  for (const only of [
    line(".list > .row"),
    line(".list[data-open] .row"),
    line(".row[data-open]"),
    line(".row:not(.row)"),
    wide(line(".row")),
  ]) {
    assert.deepEqual(unsaid(edge(".row") + forced(only)), [[1, ".row", "edge"]], only);
    assert.deepEqual(unsaid(edge(".row") + forced(`${only} ${line(".row")}`)), [], only);
  }
  assert.deepEqual(unsaid(edge(".list[data-open] > .row") + forced(line(".list .row"))), []);
  const open = [[1, ".list[data-open] > .row", "edge"]];
  const closed = line(".list:not([data-open]) .row");
  assert.deepEqual(unsaid(edge(".list[data-open] > .row") + forced(closed)), open);
  assert.deepEqual(unsaid(wide(edge(".row")) + forced(wide(line(".row")))), []);
  // An exception that rests on a line is none without it.
  const menu = edge(".menu .wrap");
  const by = ".bar .menu .wrap";
  const rests = [{ file: "shell.css", fragment: ".menu .wrap", by, reason: "in the bar" }];
  assert.deepEqual(unsaid(menu + forced(line(by)), undefined, rests), []);
  assert.deepEqual(unsaid(menu, undefined, rests), [[1, ".menu .wrap", "edge"]]);
  // A tag alone stands in the list that is named with it, in `:is()` too.
  const items = edge(".list > li + li, .other > li + li");
  assert.deepEqual(unsaid(items + forced(line(":root :is(.list > li + li, .row)"))), [
    [1, ".other > li + li", "edge"],
  ]);
});

test("in high contrast what waits or failed has a shape, and words on the accent keep their ink", () => {
  const dots = `.dot { background-color: var(--g-fg-2); }
    .dot[data-state="failed"] { background-color: var(--g-red-line); }
    .lane[data-state="late"] .lane-dot::before { background-color: var(--g-warning); }
    .drawing .drawing-dot { fill: var(--g-red); }
    .g-meter[data-tone="red"]::after { background-color: var(--g-red-line); }`;
  const shape = "{ clip-path: var(--g-shape-failed); }";
  const mark = ".dot { --g-fg-2: CanvasText; }";
  assert.deepEqual(unsaid(dots + forced(`${mark} .dot ${shape} .lane-dot::before ${shape}`)), [
    [2, '.dot[data-state="failed"]', "tone"],
    [3, '.lane[data-state="late"] .lane-dot::before', "tone"],
    [4, ".drawing .drawing-dot", "tone"],
  ]);
  const own = [
    `.dot[data-state="failed"] ${shape}`,
    `.lane[data-state="late"] .lane-dot::before ${shape}`,
    `.drawing-dot ${shape}`,
  ];
  assert.deepEqual(unsaid(dots + forced([mark, ...own].join(" "))), []);

  const pill = ".pill { background-color: var(--g-accent); color: var(--g-on-accent); }";
  const words = [[1, ".pill", "words"]];
  assert.deepEqual(unsaid(pill), words);
  assert.deepEqual(unsaid(pill + forced(".pill { color: HighlightText; }")), words);
  const kept = ".pill { color: HighlightText; forced-color-adjust: none; }";
  assert.deepEqual(unsaid(pill + forced(kept)), []);
});

test("a selection or a highlight is never the root's own, which every view transition restyles", () => {
  assert.deepEqual(
    wide(`
    ::selection { color: var(--g-fg-1); }
    .away::selection, :root::selection { color: var(--g-fg-1); }
    ::highlight(chat-find) { color: var(--g-fg-1); }`),
    [
      [2, "::selection"],
      [3, ":root::selection"],
      [4, "::highlight(chat-find)"],
    ],
  );
  assert.deepEqual(
    wide(`
    :where(.g-root) > :where(body)::selection { color: var(--g-fg-1); }
    .chat-transcript::highlight(chat-find), .name::selection { color: var(--g-fg-1); }`),
    [],
  );
});

test("what is marked is not named for every element, but where an engine hands nothing down", () => {
  const each = `:where(.g-root) ::selection { color: var(--g-fg-1); }
    .chat *::highlight(chat-find), .chat .name::selection { color: var(--g-fg-1); }`;
  assert.deepEqual(wide(each), [
    [1, ":where(.g-root) ::selection"],
    [2, ".chat *::highlight(chat-find)"],
  ]);
  assert.deepEqual(wide(`@supports not selector(::scroll-button(*)) { ${each} }`), []);
  assert.deepEqual(wide(`@media (forced-colors: active) { ${each} }`), []);
  assert.equal(wide(`@supports (color: red) { ${each} }`).length, 2);
});

test("raw hex colours fail, including ones encoded in data URLs", () => {
  assert.equal(problems(".a { color: #ededed; }").length, 1);
  assert.equal(problems(".a { border: 1px solid #FFF; }").length, 1);
  assert.equal(
    problems(`.a { background: url("data:image/svg+xml,stroke='%23858585'"); }`).length,
    1,
  );
  assert.deepEqual(problems("#add { color: var(--g-fg-1); }"), []);
});

test("raw colour functions and named colours fail outside the token files", () => {
  assert.equal(problems(".a { color: rgb(0 0 0 / 0.4); }").length, 1);
  assert.equal(problems(".a { background: hsl(210 20% 50%); }").length, 1);
  assert.equal(problems(".a { --tone: oklch(0.7 0.1 30); }").length, 1, "custom properties too");
  assert.equal(problems(".a { --tone: #fff; }").length, 1);
  assert.equal(problems(".a { border: 1px solid white; }").length, 1);
  assert.deepEqual(
    problems(
      ".a { color: color-mix(in srgb, var(--g-red) 40%, transparent); mask-image: linear-gradient(black, transparent); border-color: currentColor; }",
    ),
    [],
  );
  // The token files define the palette.
  assert.deepEqual(problems(".a { --g-fg-1: #ededed; }", "ui-tokens.css"), []);
});

test("a ground is a plain grey: a colour mixed into one fails", () => {
  const tinted = (css) => problems(css).filter((problem) => problem.startsWith("a tinted ground"));
  assert.equal(
    tinted(`
    .row { background-color: color-mix(in srgb, var(--g-accent) 8%, var(--g-bg)); }
    .notice { background: color-mix(in srgb, transparent, var(--g-red-line) 10%); }
    .card { background-image: linear-gradient(color-mix(in oklab, var(--g-volt) 4%, transparent), transparent); }`)
      .length,
    3,
  );
  assert.deepEqual(
    tinted(`
    .row { background-color: color-mix(in srgb, var(--g-fg-1) 4%, var(--g-bg)); }
    .dot { background-color: var(--g-accent-line); }
    .link { text-decoration-color: color-mix(in srgb, var(--g-volt) 36%, transparent); }`),
    [],
  );
});

test("a soft shadow must be a shadow token; hairline rings pass", () => {
  assert.match(problems(".a { box-shadow: 0 4px 12px var(--g-glass-rim); }")[0], /soft shadow/);
  assert.equal(problems(".a { box-shadow: var(--ui-thing); }").length, 1);
  assert.deepEqual(
    problems(
      ".a { box-shadow: inset 0 0 0 1px var(--g-glass-rim), 0 1px 0 var(--g-line), var(--g-shadow-pop); } .b { box-shadow: var(--ui-pane-shadow); } .c { box-shadow: none; }",
    ),
    [],
  );
});

test("controls take one of the three heights", () => {
  assert.equal(problems(".x .g-button { height: 36px; }").length, 1);
  assert.equal(problems(".x { --g-button-h: 30px; }").length, 1);
  assert.equal(problems(".palette-input { height: 52px; }", "chat.css").length, 1);
  assert.equal(problems(".x > select { min-height: 32px; }").length, 1, "on-scale px is raw too");
  assert.deepEqual(
    problems(
      [
        ".g-input { height: var(--g-control-lg); }",
        ".x { --g-button-h: var(--g-control-sm); }",
        ".x input[type='checkbox'] { height: 16px; }",
        '.x input:where([type="radio"]) { height: 16px; }',
        ".g-textarea, .g-input:where(textarea) { min-height: 72px; }",
        ".x .g-button::before { height: 6px; }",
        ".agent-row { min-height: var(--g-row-card); }",
        ".x .g-button-icon { height: 18px; }",
      ].join("\n"),
    ),
    [],
  );
});

test("a height from 24 to 68px is one of the scale's, on every selector", () => {
  assert.match(
    problems(".agent-row { min-height: 60px; }")[0],
    /^min-height: 60px; a height from 24 to 68px is one of the scale's/,
  );
  assert.equal(problems(".tab { height: 36px; }").length, 1);
  assert.equal(problems(".foot { min-height: calc(100% - 44px); }").length, 1, "in a sum too");
  assert.equal(
    problems(".a { block-size: 24px; } .b { min-block-size: 68px; }").length,
    2,
    "the band's two ends are in it",
  );
  assert.equal(
    problems(".note .g-textarea, .note .foot { min-height: 56px; }").length,
    1,
    "a list that is not text areas only",
  );
  assert.deepEqual(
    problems(
      [
        ".agent-row { min-height: var(--g-row-card); }",
        ".foot { min-height: calc(var(--g-control) + var(--g-space-24)); }",
        // Under the band: a mark's own size.
        ".dot { height: 6px; } .icon { height: 20px; } .badge { min-height: 23px; }",
        // Over it: layout. A maximum is a limit, and a width is not a height.
        ".well { height: 240px; max-height: 44px; width: 44px; }",
        ".pane { min-height: min(48vh, 480px); }",
        // A text area is as tall as its lines.
        ".note .g-textarea { min-height: 56px; }",
        ".a textarea, .b .x-textarea { min-height: 36px; }",
        // Not px, and a value given a name.
        ".line { height: 1.5em; }",
        ".x { --row-room: 44px; }",
      ].join("\n"),
    ),
    [],
  );
});

test("the shared primitives' own sheet is held to the scales; the token files define them", async (t) => {
  const { lintShared } = await import("./check-styles.mjs");
  const root = mkdtempSync(join(tmpdir(), "ghost-styles-shared-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const folder = join(root, "packages/ui/src/graphite");
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "graphite.css"),
    [
      ".g-part { padding: 14px; }",
      ".g-part { min-height: 40px; }",
      ".g-part { font-size: 15px; }",
      ".g-part { gap: var(--g-space-8); min-height: var(--g-row-tall); border-radius: var(--g-radius-10); }",
    ].join("\n"),
  );
  writeFileSync(
    join(folder, "tokens.css"),
    ":root { --g-space-8: 8px; --g-row-tall: 40px; }\n.g-root { font-size: 13px; line-height: 20px; }",
  );
  const found = lintShared(root);
  assert.deepEqual(
    found.map(({ file, line }) => `${file}:${line}`),
    [1, 2, 3].map((line) => `packages/ui/src/graphite/graphite.css:${line}`),
  );
  assert.match(found[0].problem, /14px in padding/);
  assert.match(found[1].problem, /a height from 24 to 68px/);
  assert.match(found[2].problem, /font-size 15px/);
});

test("inline styles in components take no raw colour", async () => {
  const { lintInlineColours } = await import("./check-styles.mjs");
  const inline = (source) => lintInlineColours(source, "x.tsx", []).map((found) => found.line);
  assert.deepEqual(inline('<div style={{ color: "#fff", gap: 4 }} />'), [1]);
  assert.deepEqual(inline('<div\n  style={{ background: "rgb(0 0 0)" }} />'), [2]);
  assert.deepEqual(
    inline('Object.assign(frame.style, { border: "0", background: "white" });'),
    [1],
  );
  assert.deepEqual(inline('node.style.backgroundColor = "#000";'), [1]);
  assert.deepEqual(inline('node.style.setProperty("--tone-color", "hsl(0 0% 0%)");'), [1]);
  assert.deepEqual(
    inline(
      '<div style={{ color: "var(--g-fg-1)", "--x": project.color }} />\nconst project = { color: "#8c9c88" };',
    ),
    [],
  );
});

test("spacing must use --g-space-* tokens", () => {
  assert.match(problems(".a { padding: 10px 14px; }")[0], /10px in padding/);
  assert.equal(problems(".a { padding: 10px 14px; }").length, 2);
  assert.equal(problems(".a { margin-left: -18px; }").length, 1);
  assert.equal(problems(".a { gap: 12px; }").length, 1, "on-scale px is still a raw value");
  assert.equal(problems(".a { row-gap: 0.5rem; }").length, 1);
  assert.equal(problems(".a { padding-inline: 2em; }").length, 1);
  assert.deepEqual(
    problems(".a { margin: 0 auto; padding: 0px; gap: 1px; margin-top: -1px; }"),
    [],
  );
  assert.deepEqual(problems(".a { padding-top: clamp(var(--g-space-64), 16vh, 50%); }"), []);
});

test("radii must use --g-radius-* tokens", () => {
  assert.equal(problems(".a { border-radius: 10px; }").length, 1);
  assert.equal(problems(".a { border-top-left-radius: 2px; }").length, 1);
  assert.match(problems(".a { border-radius: 30%; }")[0], /^30% radius/);
  assert.deepEqual(
    problems(".a { border-radius: 0 var(--g-radius-10) var(--g-radius-10) 0; }"),
    [],
  );
  // A circle, and an app's own mark, which keeps its shape at any size.
  assert.deepEqual(problems(".a { border-radius: 50%; } .b { border-radius: 22%; }"), []);
});

test("type sizes and line heights must use tokens", () => {
  assert.equal(problems(".a { font-size: 14px; }").length, 1);
  assert.equal(problems(".a { font-size: 0.9em; }").length, 1);
  assert.equal(problems(".a { line-height: 1.5; }").length, 1);
  assert.equal(problems(".a { line-height: 22px; }").length, 1);
  assert.deepEqual(
    problems(
      ".a { font-size: inherit; line-height: normal; } .b { line-height: var(--g-leading-prose); }",
    ),
    [],
  );
});

test("weights come only from the weight tokens, which each platform grades", () => {
  assert.equal(problems(".a { font-weight: 450; }").length, 1);
  assert.equal(problems(".a { font-weight: 600; }").length, 1);
  assert.equal(problems(".a { font-weight: 700; }").length, 1);
  assert.equal(problems(".a { font-weight: bold; }").length, 1);
  assert.deepEqual(
    problems(
      ".a { font-weight: var(--g-weight-semibold); } .b { font-weight: var(--g-weight-medium); } .c { font-weight: inherit; }",
    ),
    [],
  );
});

test("durations must use --g-dur-* tokens", () => {
  assert.equal(problems(".a { animation: peek 220ms var(--g-ease-out); }").length, 1);
  assert.equal(problems(".a { animation: spin 0.9s linear infinite; }").length, 1);
  assert.equal(problems(".a { transition-duration: 240ms; }").length, 1);
  assert.deepEqual(problems(".a { transition-duration: 0ms; animation-delay: 0s; }"), []);
});

test("the allowlist names one declaration in one file", () => {
  const allowlist = [{ file: "setup.css", fragment: "line-height: 1.1875", reason: "fluid" }];
  assert.deepEqual(problems(".a { line-height: 1.1875; }", "setup.css", allowlist), []);
  assert.equal(problems(".a { line-height: 1.1875; }", "chat.css", allowlist).length, 1);
  assert.equal(problems(".a { line-height: 1.5; }", "setup.css", allowlist).length, 1);
});

test("problems carry their file and line", () => {
  const [found] = lintStylesheet(".a {\n  color: var(--g-fg-1);\n  padding: 10px;\n}", "chat.css");
  assert.equal(found.file, "chat.css");
  assert.equal(found.line, 3);
  assert.equal(found.declaration, "padding: 10px");
});

for (const [name, css, expected] of [
  ["a clean desktop tree", ".a { padding: var(--g-space-8); }", 0],
  ["a desktop tree off the scale", ".a { padding: 10px; }", 1],
  ["a desktop tree with a token nothing defines", ".a { padding: var(--g-space-10); }", 1],
]) {
  test(`the command reports ${name}`, (t) => {
    const root = mkdtempSync(join(tmpdir(), "auracode-styles-"));
    t.after(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, "apps/desktop/src/components"), { recursive: true });
    writeFileSync(join(root, "apps/desktop/src/components/a.css"), css);
    mkdirSync(join(root, "packages/ui/src/graphite"), { recursive: true });
    writeFileSync(join(root, "packages/ui/src/graphite/tokens.css"), ":root { --g-space-8: 8px; }");
    const result = spawnSync(process.execPath, [script, root], { encoding: "utf8" });
    assert.equal(result.status, expected, result.stderr);
    if (expected !== 0)
      assert.match(
        result.stderr,
        /apps\/desktop\/src\/components\/a\.css:1: (?:10px|--g-space-10 is defined nowhere)/,
      );
  });
}

test("what an older WebKit cannot take fails, on the website too", async () => {
  const { lintOlder } = await import("./check-styles.mjs");
  const older = (css) =>
    lintOlder(css, "x.css").map(({ line, declaration }) => [line, declaration]);
  assert.deepEqual(
    older(`
    /* color-mix(in srgb, currentColor 45%, transparent) is only written about here. */
    .key { box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 45%, transparent); }
    .row { --w: round(down, var(--wide), 4px); }
    @supports (width: round(down, 1px, 1px)) { .row { margin-left: round(down, 12%, 4px); } }`),
    [
      [3, "box-shadow: inset 0 0 0 1px color-mix(in srgb, currentColor 45%, transparent)"],
      [4, "--w: round(down, var(--wide), 4px)"],
      [5, "margin-left: round(down, 12%, 4px)"],
    ],
  );
  assert.deepEqual(
    older(`
    .key { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--g-fg-1) 45%, transparent); }
    .key { outline: 1px solid currentColor; }
    .dot { width: round(6 * var(--pt), 1px); }
    @supports (scrollbar-width: thin) and (width: round(down, 1px, 1px)) {
      @media (min-width: 600px) { .row { margin-left: round(down, 12%, 4px); } }
    }`),
    [],
  );
  // A fade through black: at either end, and never a hard edge, a mask or a mix of the colour itself.
  assert.deepEqual(
    older(`
    .foot { background: linear-gradient(to bottom, transparent, var(--g-window) 40%); }
    .top { background-image: linear-gradient(var(--g-window), transparent); }`).map(
      ([line]) => line,
    ),
    [2, 3],
  );
  assert.deepEqual(
    older(`
    .foot { background: linear-gradient(color-mix(in srgb, var(--g-window) 1%, transparent), var(--g-window)); }
    .rule { background: linear-gradient(90deg, var(--g-line) 50%, transparent 0); }
    .edge { -webkit-mask-image: linear-gradient(transparent, black 3px); mask-image: linear-gradient(transparent, black 3px); }`),
    [],
  );
  // Lines of one length: the app's token knows where they are right.
  assert.equal(older(".lead { text-wrap: balance; }").length, 1);
  assert.deepEqual(older(".lead { text-wrap: var(--g-balance); }"), []);
  assert.deepEqual(lintOlder(".lead { text-wrap: balance; }", "apps/web/app/styles/x.css"), []);
  // What can be selected is said under WebKit's own name too, in the same rule and with the same word.
  assert.deepEqual(older(".log { user-select: text; }"), [[1, "user-select: text"]]);
  assert.equal(older(".log { -webkit-user-select: none; user-select: text; }").length, 1);
  assert.equal(older(".log { -webkit-user-select: text; } p { user-select: text; }").length, 1);
  assert.deepEqual(older(".log { -webkit-user-select: text; user-select: text; }"), []);
  assert.deepEqual(
    older("@media print { .log { user-select: all; -webkit-user-select: all } }"),
    [],
  );
});

test("eyebrows fail wherever they hide", async () => {
  const { lintEyebrows } = await import("./check-styles.mjs");
  const eyebrows = (text) => lintEyebrows(text, "x.css").map((found) => found.problem);
  assert.equal(eyebrows(".a {\n  text-transform: uppercase;\n}").length, 1);
  assert.equal(eyebrows(".section-kicker {\n  color: red;\n}").length, 1);
  assert.equal(eyebrows('<p className="hero-eyebrow">Work</p>').length, 1);
  assert.equal(eyebrows('.page-head::before {\n  content: "AURACODE / INFORMATION";\n}').length, 1);
  assert.deepEqual(eyebrows(".cmd::first-letter {\n  text-transform: uppercase;\n}"), []);
  assert.deepEqual(eyebrows('.a::after {\n  content: "+";\n}'), []);
  assert.deepEqual(eyebrows(".title {\n  text-transform: none;\n}"), []);
});

test("a token nothing defines fails, since the browser drops the whole declaration", async () => {
  const { definedIn, lintUndefined, lintUndefinedIn } = await import("./check-styles.mjs");
  const tokens =
    ":root {\n  --g-space-8: 8px;\n  --g-space-12: 12px;\n}\n/* --g-space-10: 10px; */\n";
  const script =
    'node.style.setProperty("--row-height", "28px");\nconst style = { "--depth": 2 };\n';
  const defined = new Set([...definedIn(tokens, true), ...definedIn(script, false)]);
  assert.deepEqual([...defined].sort(), ["--depth", "--g-space-12", "--g-space-8", "--row-height"]);
  const sheet = [
    ".pill {",
    "  padding: 0 var(--g-space-12) 0 var(--g-space-10);",
    "  height: var(--row-height);",
    "  margin: var(--maybe-unset, 0px);",
    "  /* gap: var(--in-a-comment); */",
    "  z-index: var( --depth );",
    "}",
  ].join("\n");
  const found = lintUndefined(sheet, "shell.css", defined);
  assert.equal(found.length, 1);
  assert.equal(found[0].line, 2);
  assert.match(found[0].problem, /--g-space-10 is defined nowhere/);
  // The repository itself is clean.
  assert.deepEqual(lintUndefinedIn(fileURLToPath(new URL("../../", import.meta.url))), []);
});

test("the website's sheets keep to its scales, its palettes and nothing that blurs", async () => {
  const { lintSiteSheet, lintSite } = await import("./check-styles.mjs");
  const site = (css, name = "home.css") =>
    lintSiteSheet(css, name, []).map((found) => found.problem);
  // On the scales: steps, sizes with their heights, the radius and the pill, the weights, the
  // palettes, a palette's channels at an alpha, a hairline ring.
  assert.deepEqual(
    site(`.a {
      margin: 0 auto var(--sp-8);
      padding: var(--sp-4) calc(var(--sp-6) * -1);
      gap: 1px;
      font-size: var(--t-3);
      line-height: var(--l-3);
      font-weight: 500;
      border-radius: var(--r-pill);
      color: var(--s-soft);
      background-color: rgb(var(--s-k) / 0.08);
      box-shadow: inset 0 0 0 1px var(--s-line);
    }
    .b code { font-size: 0.88em; border-radius: 50%; }`),
    [],
  );
  // Off them.
  assert.match(site(".a { padding: 18px; }")[0], /--sp-\* step/);
  assert.match(site(".a { border-radius: 10px; }")[0], /var\(--r\)/);
  assert.match(site(".field-input { border-radius: 10px; }", "admin.css")[0], /var\(--r\)/);
  assert.match(site(".a { font-size: 15px; }")[0], /--t-\* size/);
  assert.match(site(".a { line-height: 1.4; }")[0], /--l-\* height/);
  assert.deepEqual(site(".a { font-weight: 500; }"), []);
  assert.deepEqual(site(".a { font-weight: var(--s-heavy); }"), []);
  assert.deepEqual(site('@font-face { font-family: "A"; font-weight: 600 900; }'), []);
  assert.equal(site(".a { font-weight: 450; }").length, 1);
  assert.match(site(".a { font-weight: 650; }")[0], /400, 500 and var\(--s-heavy\)/);
  // Raw colours outside base.css, which defines the palettes.
  assert.match(site(".a { color: #fff; }")[0], /raw colour/);
  assert.match(site(".a { --tone: rgb(10 10 10); }", "chrome.css")[0], /raw colour/);
  assert.deepEqual(site(":root { --s-bg: #000000; }", "base.css"), []);
  // Nothing blurs or glows, in any of them, base.css and the drawn app included.
  assert.match(site(".a { backdrop-filter: blur(12px); }", "chrome.css")[0], /blurs/);
  assert.match(site(".a { filter: drop-shadow(0 0 8px var(--s-ink)); }", "mock.css")[0], /glows/);
  assert.match(site(".a { box-shadow: 0 0 24px var(--s-ink); }", "base.css")[0], /soft shadow/);
  assert.match(site(".a { text-shadow: 0 0 6px var(--m-fg-1); }", "mock.css")[0], /soft shadow/);
  // An arrival may sharpen out of a blur in its keyframes; nothing rests blurred, nothing glows.
  assert.deepEqual(site("@keyframes in { from { opacity: 0; filter: blur(14px); } }"), []);
  assert.deepEqual(site("@keyframes in { 0%, 50% { filter: blur(6px); } }", "base.css"), []);
  assert.match(site(".a { filter: blur(4px); }")[0], /at rest/);
  assert.match(site("@media (x) { .a { filter: blur(4px); } }")[0], /at rest/);
  assert.match(
    site("@keyframes in { from { filter: drop-shadow(0 0 8px var(--s-ink)); } }")[0],
    /glows/,
  );
  // The drawn app keeps the desktop's measures: only its palette and the no-blur rule apply.
  assert.deepEqual(site(".a { padding: 18px; font-size: 13px; }", "mock.css"), []);
  // New page sheets are covered without registering their names. Remote has app tokens.
  for (const name of ["plans.css", "updates.css", "new-page.css"]) {
    assert.match(site(".a { padding: 18px; }", name)[0], /--sp-\* step/);
  }
  assert.deepEqual(
    site(
      ".a { font-size: var(--g-text-ui); padding: 8px; font-weight: var(--g-weight-medium); }",
      "remote.css",
    ),
    [],
  );
  for (const declaration of [
    "padding: 27px",
    "font-size: 33px",
    "font-weight: 700",
    "line-height: 29px",
    "border-radius: 23px",
    "color: #fff",
  ]) {
    assert.equal(site(`.a { ${declaration}; }`, "remote.css").length, 1);
  }
  // The site itself is clean.
  assert.deepEqual(lintSite(fileURLToPath(new URL("../../", import.meta.url))), []);
});

test("a part moved from code goes by send, or Chromium may leave it dead to the pointer", () => {
  const said = (source) => lintSent(source, "apps/desktop/src/components/Pane.tsx");
  assert.equal(said("send(part, [from, to], timing.way);").length, 0);
  const [found] = said(
    "const a = 1;\npart?.animate([{ transform: `translate(${x}px)` }], timing);",
  );
  assert.equal(found.line, 2);
  assert.match(found.declaration, /translate/);
  assert.equal(said("tile.animate?.([{ opacity: 0 }], { duration: 100 });").length, 1);
  // Nothing in a pseudo-element can be pressed or read.
  assert.equal(said('to.animate(frames, { duration, pseudoElement: "::before" });').length, 0);
});
