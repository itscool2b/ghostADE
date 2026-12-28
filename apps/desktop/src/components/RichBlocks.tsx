import { CopyButton } from "@ghost/ui/graphite";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useReducer,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { errorMessage } from "../lib/errors";
import { highlightCode } from "../lib/highlight";
import "./rich-blocks.css";

/**
 * Code, math and diagrams in answers (owner's plan, 4 November 2026, missing features A). Agent
 * text still never becomes HTML: highlight.js's spans are rebuilt as elements, KaTeX builds its
 * own DOM nodes, and Mermaid's SVG (strict security, text labels only) is parsed as XML. KaTeX
 * and Mermaid load the first time an answer needs them.
 */

const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&quot;": '"',
  "&#x27;": "'",
  "&#39;": "'",
};

/**
 * highlight.js's HTML as elements. It writes only `<span class="hljs-…">`, `</span>` and escaped
 * text, so anything else (which it never writes) stays text.
 */
export function highlightNodes(html: string): ReactNode[] {
  const root: ReactNode[] = [];
  const stack: { className: string; children: ReactNode[] }[] = [];
  const target = () => stack[stack.length - 1]?.children ?? root;
  let key = 0;
  for (const match of html.matchAll(/<span class="([\w\s-]+)">|<\/span>|[^<]+|</g)) {
    const [token, className] = match;
    if (className !== undefined) stack.push({ className, children: [] });
    else if (token === "</span>") {
      const span = stack.pop();
      if (span)
        target().push(
          <span key={key++} className={span.className}>
            {span.children}
          </span>,
        );
    } else target().push(token.replace(/&(?:amp|lt|gt|quot|#x27|#39);/g, (e) => ENTITIES[e] ?? e));
  }
  while (stack.length > 0) {
    const span = stack.pop();
    if (span) target().push(...span.children);
  }
  return root;
}

/**
 * How often a code block that is still streaming is coloured again. Colouring reads the whole
 * block, so doing it on every streamed frame costs the square of the block's length: a long file
 * written by an agent would spend most of each frame on it. Between two colourings the new text
 * shows plain after the coloured part, and the closed block is coloured in full.
 */
export const STREAMING_HIGHLIGHT_MS = 200;

/** What a code block shows now: the part coloured last, and the text that arrived since. */
interface Highlighted {
  readonly code: string;
  readonly lang: string;
  readonly nodes: ReactNode[] | null;
  readonly at: number;
}

/**
 * Whether the last colouring still serves: the block is still streaming, only grew, and was
 * coloured less than [`STREAMING_HIGHLIGHT_MS`] ago.
 */
export function keepsHighlight(
  last: { readonly code: string; readonly lang: string; readonly at: number } | null,
  code: string,
  lang: string,
  closed: boolean,
  now: number,
): boolean {
  return (
    last !== null &&
    !closed &&
    last.lang === lang &&
    now - last.at < STREAMING_HIGHLIGHT_MS &&
    code.length > last.code.length &&
    code.startsWith(last.code)
  );
}

/** A fenced code block, coloured when its language is known. */
export function CodeBlock({
  lang,
  code,
  closed,
}: {
  readonly lang: string;
  readonly code: string;
  readonly closed: boolean;
}) {
  const last = useRef<Highlighted | null>(null);
  const [, recolor] = useReducer((count: number) => count + 1, 0);
  const now = typeof performance === "undefined" ? 0 : performance.now();
  if (last.current?.code !== code || last.current.lang !== lang) {
    if (!keepsHighlight(last.current, code, lang, closed, now)) {
      const html = highlightCode(code, lang);
      last.current = { code, lang, nodes: html === null ? null : highlightNodes(html), at: now };
    }
  }
  const shown = last.current;
  const colored = shown?.nodes ?? null;
  const plain = shown === null ? code : code.slice(shown.code.length);
  const waiting = plain.length > 0 && shown !== null;
  // The stream may stop without another frame: colour what arrived last once it has rested.
  useEffect(() => {
    if (!waiting) return;
    const timer = setTimeout(recolor, STREAMING_HIGHLIGHT_MS);
    return () => clearTimeout(timer);
  }, [waiting]);
  return (
    <div className="code-block">
      <div className="code-header">
        <span className="code-lang">{lang || "Code"}</span>
        <CopyButton text={code} label="Copy code" />
      </div>
      <pre data-test-block="code" aria-busy={!closed}>
        <code className={colored ? "hljs" : undefined}>
          {colored ?? shown?.code ?? ""}
          {plain}
        </code>
      </pre>
    </div>
  );
}

type Katex = typeof import("katex").default;
let katex: Promise<Katex> | null = null;
function loadKatex(): Promise<Katex> {
  katex ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(
    ([module]) => module.default,
  );
  return katex;
}

/** TeX as math, set by KaTeX; the TeX itself shows until KaTeX has loaded, and if it cannot. */
export function MathView({ tex, display }: { readonly tex: string; readonly display: boolean }) {
  const block = useRef<HTMLDivElement>(null);
  const inline = useRef<HTMLSpanElement>(null);
  const [ready, setReady] = useState<Katex | null>(null);
  useEffect(() => {
    let live = true;
    loadKatex().then(
      (module) => {
        if (live) setReady(() => module);
      },
      () => {
        // The TeX stays as text.
      },
    );
    return () => {
      live = false;
    };
  }, []);
  const [failed, setFailed] = useState(false);
  useLayoutEffect(() => {
    const target = display ? block.current : inline.current;
    if (!ready || !target) return;
    try {
      ready.render(tex, target, {
        displayMode: display,
        throwOnError: true,
        trust: false,
        strict: "ignore",
        output: "htmlAndMathml",
      });
      setFailed(false);
    } catch {
      setFailed(true);
    }
  }, [ready, tex, display]);
  const source = display ? `$$${tex}$$` : `$${tex}$`;
  if (failed || !ready)
    return display ? (
      <pre className="math-source" data-test-block="math">
        {source}
      </pre>
    ) : (
      <code className="math-source">{source}</code>
    );
  return display ? (
    <div ref={block} className="math-block" data-test-block="math" title={tex} />
  ) : (
    <span ref={inline} className="math-inline" title={tex} />
  );
}

/** The document's appearance and theme, so a diagram redraws in the new colours. */
function subscribeTheme(change: () => void): () => void {
  const observer = new MutationObserver(change);
  observer.observe(document.documentElement, {
    attributes: true,
    attributeFilter: ["data-theme", "data-palette"],
  });
  return () => observer.disconnect();
}
function themeKey(): string {
  const root = document.documentElement;
  return `${root.dataset.theme ?? ""}/${root.dataset.palette ?? ""}`;
}

/**
 * The theme's colours as Mermaid takes them. It mixes tints of its own from what it is given, and
 * reads only plain colours, so each token is laid on the block's ground and read back as one. They
 * are read where the diagram goes, which has the theme's own in high contrast too (shell.css).
 */
function diagramColors(at: Element): (name: string) => string {
  const style = getComputedStyle(at);
  const token = (name: string) => style.getPropertyValue(name).trim();
  const canvas = document.createElement("canvas");
  canvas.width = 1;
  canvas.height = 1;
  const pen = canvas.getContext("2d", { willReadFrequently: true });
  return (name) => {
    if (!pen) return token(name);
    for (const color of [token("--g-surface-1"), token(name)]) {
      pen.fillStyle = color;
      pen.fillRect(0, 0, 1, 1);
    }
    const [red = 0, green = 0, blue = 0] = pen.getImageData(0, 0, 1, 1).data;
    return `#${[red, green, blue].map((part) => part.toString(16).padStart(2, "0")).join("")}`;
  };
}

type Mermaid = typeof import("mermaid").default;
let mermaid: Promise<Mermaid> | null = null;
let diagrams = 0;
function loadMermaid(): Promise<Mermaid> {
  // It asks this of every link in a diagram, and WebKit answers it from macOS 14 on.
  URL.canParse ??= (address, base) => {
    try {
      return Boolean(new URL(address, base));
    } catch {
      return false;
    }
  };
  mermaid ??= import("mermaid").then((module) => module.default);
  return mermaid;
}

/** The boxes that have the corners everything else has. */
const BOXES =
  ":is(.node, .cluster, .actor-man) rect, rect:is(.actor, .note, .activation0, .activation1, .activation2)";

/**
 * What Mermaid wrote, as a drawing. It gives a linked box an address in a namespace it never names,
 * which no reader of XML takes: a diagram with one link in it was not drawn at all. The box is drawn
 * without its link, which nothing here opens; the code has the address. A box's corners stand on the
 * box itself, because WebKit 16 rounds none it only finds in a stylesheet.
 */
function drawingOf(markup: string): SVGSVGElement {
  const named = markup.includes("xmlns:xlink=")
    ? markup
    : markup.replace("<svg ", '<svg xmlns:xlink="http://www.w3.org/1999/xlink" ');
  const parsed = new DOMParser().parseFromString(named, "image/svg+xml");
  if (parsed.documentElement.nodeName !== "svg" || parsed.querySelector("parsererror"))
    throw new Error("Mermaid returned something other than a drawing.");
  const drawing = document.importNode(parsed.documentElement, true) as unknown as SVGSVGElement;
  for (const link of drawing.querySelectorAll("a")) {
    const box = document.createElementNS("http://www.w3.org/2000/svg", "g");
    for (const { name, value } of link.attributes)
      if (!/^(xlink:href|href|target|rel)$/.test(name)) box.setAttribute(name, value);
    box.append(...link.childNodes);
    link.replaceWith(box);
  }
  const corner = getComputedStyle(document.documentElement).getPropertyValue("--g-radius-8").trim();
  for (const box of drawing.querySelectorAll(BOXES)) {
    box.setAttribute("rx", corner);
    box.setAttribute("ry", corner);
  }
  // A journey writes a part's name in the color of its box, and a step's in white.
  for (const words of drawing.querySelectorAll<SVGTextElement>("text.journey-section, text.task"))
    words.style.fill = "var(--g-fg-1)";
  centerStates(drawing);
  return drawing;
}

/**
 * Mermaid starts a state's name at the left of its box, which is never narrower than 120px. Its
 * label is moved back by half its own width, so that is where the middle of the name belongs.
 */
function centerStates(drawing: Element): void {
  for (const label of drawing.querySelectorAll(".statediagram-state > .label")) {
    const [text, more] = label.querySelectorAll("text");
    const half = /translate\(-([\d.]+)/.exec(label.getAttribute("transform") ?? "")?.[1];
    if (!text || more || half === undefined) continue;
    text.setAttribute("text-anchor", "middle");
    for (const row of text.querySelectorAll(".text-outer-tspan")) row.setAttribute("x", half);
  }
}

/** A Mermaid diagram in the theme's colours, with its code a click away. */
export function MermaidBlock({
  code,
  closed,
}: {
  readonly code: string;
  readonly closed: boolean;
}) {
  const theme = useSyncExternalStore(subscribeTheme, themeKey, () => "");
  const [view, setView] = useState<"diagram" | "code">("diagram");
  const [svg, setSvg] = useState<SVGSVGElement | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const holder = useRef<HTMLDivElement>(null);
  useEffect(() => {
    void theme;
    if (!closed) return;
    let live = true;
    loadMermaid()
      .then(async (engine) => {
        const color = diagramColors(holder.current ?? document.documentElement);
        const [ground, node, edge] = [
          color("--g-surface-1"),
          color("--g-chosen"),
          color("--g-accent"),
        ];
        const [ink, quiet, group, line] = [
          color("--g-fg-1"),
          color("--g-fg-3"),
          color("--g-surface-2"),
          color("--g-line"),
        ];
        const sans = getComputedStyle(document.documentElement).getPropertyValue("--g-sans").trim();
        engine.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          // dagre ships with Mermaid; its ELK layout is left out (lib/elkStub.ts).
          layout: "dagre",
          suppressErrorRendering: true,
          htmlLabels: false,
          flowchart: { htmlLabels: false },
          // A journey's words are HTML unless it is told otherwise, and that is taken out again.
          journey: { textPlacement: "tspan", titleFontFamily: sans, taskFontFamily: sans },
          // Flat boxes with one edge: its newer look draws a shadow and a gradient round each.
          look: "classic",
          theme: "base",
          fontFamily: sans,
          themeVariables: {
            background: ground,
            mainBkg: node,
            primaryColor: node,
            primaryTextColor: ink,
            primaryBorderColor: edge,
            nodeBorder: edge,
            secondaryColor: group,
            secondaryTextColor: ink,
            secondaryBorderColor: line,
            tertiaryColor: ground,
            tertiaryTextColor: ink,
            tertiaryBorderColor: line,
            clusterBkg: group,
            clusterBorder: line,
            titleColor: ink,
            edgeLabelBackground: ground,
            noteBkgColor: group,
            noteTextColor: ink,
            noteBorderColor: line,
            lineColor: quiet,
            textColor: ink,
            fontSize: "13px",
          },
        });
        const { svg: markup } = await engine.render(`aura-diagram-${++diagrams}`, code);
        const drawing = drawingOf(markup);
        if (live) {
          setSvg(drawing);
          setProblem(null);
        }
      })
      .catch((error: unknown) => {
        if (live) {
          setSvg(null);
          setProblem(errorMessage(error, "Mermaid could not draw this diagram."));
        }
      });
    return () => {
      live = false;
    };
  }, [code, closed, theme]);
  useLayoutEffect(() => {
    const target = holder.current;
    if (!target) return;
    target.replaceChildren(...(svg && view === "diagram" ? [svg] : []));
  }, [svg, view]);
  const drawn = svg !== null && view === "diagram";
  return (
    <div className="code-block mermaid-block" data-test-block="mermaid">
      <div className="code-header">
        <span className="code-lang">Mermaid</span>
        {svg ? (
          // biome-ignore lint/a11y/useSemanticElements: two toggle buttons inside a code header row, where a fieldset's box would break the row.
          <span className="mermaid-views" role="group" aria-label="Show">
            <button
              type="button"
              aria-pressed={view === "diagram"}
              onClick={() => setView("diagram")}
            >
              Diagram
            </button>
            <button type="button" aria-pressed={view === "code"} onClick={() => setView("code")}>
              Code
            </button>
          </span>
        ) : null}
        <CopyButton text={code} label="Copy code" />
      </div>
      <div ref={holder} className="mermaid-diagram" hidden={!drawn} />
      {drawn ? null : (
        <pre aria-busy={!closed}>
          <code>{code}</code>
        </pre>
      )}
      {problem ? <p className="mermaid-problem">{problem}</p> : null}
    </div>
  );
}
