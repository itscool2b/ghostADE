/**
 * Where find marks its words. An engine's own highlights lie behind the letters and go where they
 * go. WebKit has them from 17.2 on (macOS 14.2): before it a sheet over the rows is cut to the
 * words' boxes, a second one to the match that is shown, and both are cut again when a row moves.
 * What hides its words, as a folded prompt or a code block that scrolls, hides their marks too.
 */
export interface FindMarks {
  /** Marks every match, and `shown` as the one the find bar is at. */
  readonly paint: (all: readonly Range[], shown: Range | null) => void;
  readonly clear: () => void;
  /** Calls `again` when the marks no longer lie on their words, until the function it gives. */
  readonly follow: (again: () => void) => () => void;
}

export function findMarks(scroller: HTMLElement): FindMarks {
  const registry = typeof CSS === "undefined" ? undefined : CSS.highlights;
  return registry && typeof Highlight !== "undefined"
    ? highlighted(registry)
    : drawn(scroller.querySelector<HTMLElement>(".chat-virtual") ?? scroller);
}

/** The highlight registry belongs to the window. Clearing a find bar only removes its ranges. */
const owners = new WeakMap<
  HighlightRegistry,
  Map<symbol, { all: readonly Range[]; shown: Range | null }>
>();
function highlighted(registry: HighlightRegistry): FindMarks {
  const owner = Symbol();
  const entries =
    owners.get(registry) ?? new Map<symbol, { all: readonly Range[]; shown: Range | null }>();
  owners.set(registry, entries);
  const paint = () => {
    const visible = [...entries.values()];
    const all = visible.flatMap((entry) => entry.all);
    const selected = visible.flatMap((entry) => (entry.shown ? [entry.shown] : []));
    if (all.length) registry.set("chat-find", new Highlight(...all));
    else registry.delete("chat-find");
    if (selected.length) registry.set("chat-find-current", new Highlight(...selected));
    else registry.delete("chat-find-current");
  };
  return {
    paint: (all, shown) => {
      entries.set(owner, { all, shown });
      paint();
    },
    clear: () => {
      if (entries.delete(owner)) paint();
    },
    follow: () => () => {},
  };
}

/** The four edges of a box, or of the room that shows it. */
interface Edges {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

const OPEN: Edges = { left: -Infinity, top: -Infinity, right: Infinity, bottom: Infinity };

/** What two of them have in common. Nothing, when its right is not over its left. */
const common = (one: Edges, other: Edges): Edges => ({
  left: Math.max(one.left, other.left),
  top: Math.max(one.top, other.top),
  right: Math.min(one.right, other.right),
  bottom: Math.min(one.bottom, other.bottom),
});

function drawn(host: HTMLElement): FindMarks {
  const sheets = () => host.querySelectorAll<HTMLElement>(":scope > .chat-find-sheet");
  const sheet = (shown: boolean): HTMLElement => {
    const one = document.createElement("div");
    one.className = "chat-find-sheet";
    one.toggleAttribute("data-shown", shown);
    one.setAttribute("aria-hidden", "true");
    host.append(one);
    return one;
  };
  /** What the parts round `part` let be seen of it. `known` keeps each answer for one painting. */
  const room = (part: Element | null, known: Map<Element, Edges>): Edges => {
    if (!part || part === host) return OPEN;
    const before = known.get(part);
    if (before) return before;
    const around = room(part.parentElement, known);
    const { display, overflowX, overflowY } = getComputedStyle(part);
    let edges = around;
    if (display !== "inline" && (overflowX !== "visible" || overflowY !== "visible")) {
      const box = part.getBoundingClientRect();
      const left = box.left + part.clientLeft;
      const top = box.top + part.clientTop;
      const across = overflowX === "visible" ? {} : { left, right: left + part.clientWidth };
      const down = overflowY === "visible" ? {} : { top, bottom: top + part.clientHeight };
      edges = common(around, { ...OPEN, ...across, ...down });
    }
    known.set(part, edges);
    return edges;
  };
  /** Only its style changes: what watches the transcript for new words never hears of it. */
  const cut = (one: HTMLElement, ranges: readonly Range[], known: Map<Element, Edges>) => {
    const boxes = ranges
      .flatMap((range) => {
        const seen = room(range.startContainer.parentElement, known);
        return [...range.getClientRects()].map((box) => common(box, seen));
      })
      .filter((box) => box.right > box.left && box.bottom > box.top);
    one.hidden = boxes.length === 0;
    if (one.hidden) return;
    const at = host.getBoundingClientRect();
    const left = Math.min(...boxes.map((box) => box.left));
    const top = Math.min(...boxes.map((box) => box.top));
    one.style.left = `${left - at.left}px`;
    one.style.top = `${top - at.top}px`;
    one.style.width = `${Math.max(...boxes.map((box) => box.right)) - left}px`;
    one.style.height = `${Math.max(...boxes.map((box) => box.bottom)) - top}px`;
    const path = boxes.map((box) => {
      const width = box.right - box.left;
      return `M${box.left - left} ${box.top - top}h${width}v${box.bottom - box.top}h${-width}z`;
    });
    one.style.clipPath = `path("${path.join("")}")`;
  };
  return {
    paint: (all, shown) => {
      const [every = sheet(false), one = sheet(true)] = sheets();
      const known = new Map<Element, Edges>();
      cut(
        every,
        all.filter((range) => range !== shown),
        known,
      );
      cut(one, shown ? [shown] : [], known);
    },
    clear: () => {
      for (const one of sheets()) one.remove();
    },
    follow: (again) => {
      const rows = host.querySelector(".chat-virtual-rows") ?? host;
      const moved = new MutationObserver(again);
      moved.observe(rows, { attributes: true, attributeFilter: ["style"], subtree: true });
      const sized = new ResizeObserver(again);
      sized.observe(host);
      // A code block that scrolls takes its words along. It tells nobody above it, so listen first.
      host.addEventListener("scroll", again, { capture: true, passive: true });
      return () => {
        moved.disconnect();
        sized.disconnect();
        host.removeEventListener("scroll", again, { capture: true });
      };
    },
  };
}
