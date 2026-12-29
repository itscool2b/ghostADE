import type { Terminal } from "@xterm/xterm";
import { subscribeAppearance } from "../lib/appearance";
import { laidOut } from "../lib/laidOut";
import { type TerminalFontOptions, type TerminalVariant, terminalFonts } from "../lib/terminalFont";
import {
  cancelsDefault,
  copiesSelection,
  focusBeyond,
  leavesTerminal,
  scrollsTerminal,
  typesText,
} from "./terminalKeys";
import "./xterm.css";

/** An opened xterm view in Graphite's terminal colours, fitted to its element. */
export interface XtermView {
  readonly term: Terminal;
  /** Fits rows and columns to the element; does nothing while it has no size. */
  fit(): void;
  /** Fits it now, and again whenever its element has another size, until it is disposed of. */
  follow(): void;
  dispose(): void;
}

export interface XtermOptions {
  readonly inputLabel: string;
  readonly onLink?: (url: string) => void;
  readonly keys?: (event: KeyboardEvent) => boolean;
  /**
   * A terminal chat runs an agent's whole interface: deep scrollback and the blinking cursor its
   * prompt expects. A shell in the docked panel and a tool's sheet keep the compact defaults. All
   * draw with the person's terminal font unless they chose Ghost's (lib/terminalFont.ts).
   */
  readonly variant?: TerminalVariant;
}

type XtermModules = {
  readonly Terminal: typeof import("@xterm/xterm").Terminal;
  readonly FitAddon: typeof import("@xterm/addon-fit").FitAddon;
  readonly WebglAddon: typeof import("@xterm/addon-webgl").WebglAddon;
};
let modules: Promise<XtermModules> | null = null;

/** How long a terminal waits for what it draws with. After that it opens and measures again later. */
const FONT_PATIENCE_MS = 1000;

/**
 * WebKitGTK, Ghost's window on Linux, stops showing a canvas the moment that is given a size, and
 * shows the new picture with the page's next frame: a terminal stood empty for a frame or two as a
 * pane came in beside it, and now and then while its edge was dragged. There it keeps its size until
 * its place has stood still for longer than a pane takes to come in, when nothing is seen between.
 * It is drawn again meanwhile, for a canvas that moves shows only what is drawn as it sets out.
 */
const CLEARS_AT_ONCE =
  typeof navigator !== "undefined" &&
  /\bLinux\b.*\bAppleWebKit\b/u.test(navigator.userAgent) &&
  !/Chrome|Android/u.test(navigator.userAgent);
const STILL_MS = 300;

/** The font a terminal of `variant` draws with now, in Ghost's own stack when it is Ghost's. */
function fontOf(variant: TerminalVariant): TerminalFontOptions {
  const own = getComputedStyle(document.documentElement).getPropertyValue("--g-mono").trim();
  return terminalFonts.resolve(variant, own || '"Geist Mono Variable", monospace');
}

/**
 * The faces of `font` that are still on their way, as a promise; `null` when all are here. A
 * WebKit says a face is here as soon as anything on the page has asked for it, so while any face
 * is loading its word is not enough: `load` answers once these are here, at once where they are.
 */
function awaited({ fontSize, fontFamily }: TerminalFontOptions): Promise<unknown> | null {
  const faces = document.fonts as FontFaceSet | undefined;
  const face = `${fontSize}px ${fontFamily}`;
  try {
    const here = !faces || (faces.status === "loaded" && faces.check(face));
    return here ? null : faces.load(face).catch(() => {});
  } catch {
    // A name the engine cannot read as a font: xterm falls back as it always did.
    return null;
  }
}

/**
 * What a terminal needs before it opens: xterm, the system's terminal font and the faces it draws
 * with. xterm measures its cells once, as it opens, and the program is started at that size. With
 * a face still on its way it measured another's letters and never again; with a font that arrived
 * a moment later the program was told a new size as it wrote its first line, and a shell then
 * writes its prompt twice.
 */
export async function loadXterm(variant: TerminalVariant): Promise<XtermModules> {
  const fonts = terminalFonts.load().then(() => awaited(fontOf(variant)));
  const patience = new Promise((resolve) => setTimeout(resolve, FONT_PATIENCE_MS));
  const [ready] = await Promise.all([loadModules(), Promise.race([fonts, patience])]);
  return ready;
}

/** xterm loads on first use, once; the chat screen does not pay for it until a terminal opens. */
function loadModules(): Promise<XtermModules> {
  modules ??= Promise.all([
    import("@xterm/xterm"),
    import("@xterm/addon-fit"),
    import("@xterm/addon-webgl"),
  ]).then(([xterm, fit, webgl]) => ({
    Terminal: xterm.Terminal,
    FitAddon: fit.FitAddon,
    WebglAddon: webgl.WebglAddon,
  }));
  return modules;
}

/** Loads xterm, then opens it in `element` (which must be in the page by then). */
export async function openXterm(element: HTMLElement, options: XtermOptions): Promise<XtermView> {
  return createXterm(await loadXterm(options.variant ?? "tool"), element, options);
}

/**
 * Opens xterm in `element`, shared by the terminal sheet, the docked panel and terminal chats:
 * code text on surface-1 and the ANSI palette (visual-language 3.1), the Term type size, no
 * blinking cursor, a screen reader mode, and input disabled until the caller enables it. Output
 * can never set the OS clipboard (OSC 52 is swallowed); `keys` decides which key events xterm
 * handles at all, within the rules of terminalKeys.ts. xterm measures its cells here, so `element`
 * must be in the page.
 */
export function createXterm(
  { Terminal, FitAddon, WebglAddon }: XtermModules,
  element: HTMLElement,
  options: XtermOptions,
): XtermView {
  const variant = options.variant ?? "tool";
  const font = fontOf(variant);
  const term = new Terminal({
    cols: 80,
    rows: 24,
    scrollback: variant === "chat" ? 10000 : 1000,
    fontSize: font.fontSize,
    lineHeight: font.lineHeight,
    fontFamily: font.fontFamily,
    cursorBlink: variant === "chat",
    screenReaderMode: true,
    disableStdin: true,
    logLevel: "off",
    theme: terminalTheme(),
    linkHandler: {
      activate: (_event, uri) => {
        try {
          const url = new URL(uri);
          if (url.protocol === "https:" || url.protocol === "http:") options.onLink?.(url.href);
        } catch {
          /* Malformed links remain terminal text. */
        }
      },
    },
  });
  const fitAddon = new FitAddon();
  term.loadAddon(fitAddon);
  term.attachCustomKeyEventHandler((event) => {
    const leaving = leavesTerminal(event);
    if (leaving !== null) {
      if (event.type === "keydown") {
        event.preventDefault();
        event.stopPropagation();
        focusBeyond(element, leaving);
      }
      return false;
    }
    if (copiesSelection(event)) {
      event.preventDefault();
      event.stopPropagation();
      if (term.hasSelection())
        void navigator.clipboard?.writeText(term.getSelection()).catch(() => {});
      return false;
    }
    // Nothing runs to take the keys: they work in the app, and Tab reaches what follows.
    if (term.options.disableStdin) return scrollsTerminal(event);
    if (options.keys && !options.keys(event)) return false;
    if (typesText(event)) event.stopPropagation();
    return true;
  });
  // In screen reader mode xterm leaves most keys it sends uncancelled, so the browser, the app
  // and the window would act on them too: Shift+Tab sent its code and moved focus out of the
  // terminal. Every key it sent but typed text is the program's alone (terminalKeys.ts).
  const held = term.onKey(({ domEvent }) => {
    domEvent.stopPropagation();
    if (cancelsDefault(domEvent)) domEvent.preventDefault();
  });
  // xterm's fit counts the padding and the border of the box it is opened in as room for rows and
  // columns, and the last of each were cut. It gets a box that has neither.
  const host = document.createElement("div");
  host.className = "xterm-host";
  element.append(host);
  term.open(host);
  term.textarea?.setAttribute("aria-label", options.inputLabel);
  term.textarea?.setAttribute("aria-description", "Ctrl+Tab leaves the terminal.");
  // The canvas renderer is optional; terminal IO stays usable if WebGL is unavailable or lost.
  try {
    const webgl = new WebglAddon();
    webgl.onContextLoss(() => webgl.dispose());
    term.loadAddon(webgl);
  } catch {
    // xterm keeps its DOM renderer. It puts the canvas in the page before it knows whether it can
    // draw on it, and where a WebGL is there and does not work, nobody takes that out again.
    for (const canvas of host.querySelectorAll("canvas")) canvas.remove();
  }
  // A canvas that is given a new size is empty, and xterm draws on it again one frame later: a
  // terminal went blank for that frame whenever a pane opened beside it, and with every row its edge
  // was dragged over. What is to be drawn is drawn as soon as the canvas has its size, before the
  // window is painted. This observer is made after xterm's own, which corrects that size where a
  // point is not a whole number of pixels, so it is asked after that too.
  const canvas = host.querySelector("canvas:not(.xterm-link-layer)");
  const sized =
    canvas && typeof ResizeObserver !== "undefined"
      ? new ResizeObserver(() => drawNow(term))
      : null;
  if (canvas) sized?.observe(canvas);
  // Output cannot set the OS clipboard. Copying is always the user's own action.
  const clipboard = term.parser.registerOscHandler(52, () => true);
  // A new appearance repaints every terminal, detached and inactive tabs too. Their buffers,
  // selection and running PTY survive.
  const unsubscribeAppearance = subscribeAppearance(() => {
    term.options.theme = terminalTheme();
  });
  // A new font choice, or the system's font arriving after the first paint, reflows every
  // terminal in place: its buffer and running process stay. xterm measures as the font is set, so
  // a face that is not here yet comes first.
  let disposed = false;
  const refont = () => {
    if (disposed) return;
    const next = fontOf(variant);
    if (
      term.options.fontFamily === next.fontFamily &&
      term.options.fontSize === next.fontSize &&
      term.options.lineHeight === next.lineHeight
    )
      return;
    const coming = awaited(next);
    if (coming) {
      void coming.then(() => {
        // Where a face could not be had, asking for it again would never end.
        if (!disposed && sameFont(next, fontOf(variant))) wear(next);
      });
      return;
    }
    wear(next);
  };
  const wear = (next: TerminalFontOptions) => {
    term.options.fontFamily = next.fontFamily;
    term.options.fontSize = next.fontSize;
    term.options.lineHeight = next.lineHeight;
    fitView();
  };
  const unsubscribeFont = terminalFonts.subscribe(refont);
  // A face that took longer than the terminal waited: its cells are measured again as it comes, and
  // what was drawn in another's letters is drawn anew. xterm measures when the family changes.
  void awaited(font)?.then(() => {
    if (disposed || !sameFont(font, fontOf(variant))) return;
    term.options.fontFamily = `${font.fontFamily}, monospace`;
    term.options.fontFamily = font.fontFamily;
    term.clearTextureAtlas();
    fitView();
  });
  const fitView = () => {
    // Behind Settings it has no box, and its width reads as the "100%" of its sheet, which xterm's
    // fit takes for 100 pixels: the shell, or the agent in it, was told of 12 columns and drew itself
    // again in them. It is measured as it shows again.
    if (!laidOut(host)) return;
    const dimensions = fitAddon.proposeDimensions();
    if (!dimensions || dimensions.cols < 2 || dimensions.rows < 1) return;
    term.resize(Math.min(1000, dimensions.cols), Math.min(1000, dimensions.rows));
  };
  let still: ReturnType<typeof setTimeout> | undefined;
  let place: ResizeObserver | null = null;
  const follow = () => {
    fitView();
    if (place) return;
    place = new ResizeObserver(() => {
      if (!CLEARS_AT_ONCE) return fitView();
      term.refresh(0, term.rows - 1);
      drawNow(term);
      clearTimeout(still);
      still = setTimeout(fitView, STILL_MS);
    });
    place.observe(element);
  };
  return {
    term,
    fit: fitView,
    follow,
    dispose: () => {
      disposed = true;
      clearTimeout(still);
      place?.disconnect();
      sized?.disconnect();
      unsubscribeAppearance();
      unsubscribeFont();
      clipboard.dispose();
      held.dispose();
      term.dispose();
      host.remove();
    },
  };
}

/** What xterm keeps to draw in its next frame, by its own names: nothing it offers draws at once. */
interface Kept {
  readonly _core?: {
    readonly _renderService?: { readonly _renderDebouncer?: { _innerRefresh?(): void } };
  };
}

function drawNow(term: Terminal): void {
  (term as unknown as Kept)._core?._renderService?._renderDebouncer?._innerRefresh?.();
}

function sameFont(one: TerminalFontOptions, other: TerminalFontOptions): boolean {
  return (
    one.fontFamily === other.fontFamily &&
    one.fontSize === other.fontSize &&
    one.lineHeight === other.lineHeight
  );
}

/** Resolve from the root so inactive terminal tabs do not lose their palette while detached. */
function terminalTheme(): NonNullable<Terminal["options"]["theme"]> {
  const styles = getComputedStyle(document.documentElement);
  const color = (name: string) => styles.getPropertyValue(name).trim();
  return {
    background: color("--g-terminal-bg"),
    foreground: color("--g-terminal-fg"),
    cursor: color("--g-terminal-cursor"),
    cursorAccent: color("--g-terminal-cursor-text"),
    selectionBackground: color("--g-terminal-selection"),
    selectionForeground: color("--g-fg-1"),
    black: color("--g-ansi-black"),
    red: color("--g-ansi-red"),
    green: color("--g-ansi-green"),
    yellow: color("--g-ansi-yellow"),
    blue: color("--g-ansi-blue"),
    magenta: color("--g-ansi-magenta"),
    cyan: color("--g-ansi-cyan"),
    white: color("--g-ansi-white"),
    brightBlack: color("--g-ansi-bright-black"),
    brightRed: color("--g-ansi-bright-red"),
    brightGreen: color("--g-ansi-bright-green"),
    brightYellow: color("--g-ansi-bright-yellow"),
    brightBlue: color("--g-ansi-bright-blue"),
    brightMagenta: color("--g-ansi-bright-magenta"),
    brightCyan: color("--g-ansi-bright-cyan"),
    brightWhite: color("--g-ansi-bright-white"),
  };
}
