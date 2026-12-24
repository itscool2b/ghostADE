/**
 * Where find marks its words. An engine's own highlights lie behind the letters and go where they
 * go. WebKit has them from 17.2 on (macOS 14.2): before it a sheet over the rows is cut to the
 * words' boxes, a second one to the match that is shown, and both are cut again when a row moves.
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

function highlighted(registry: HighlightRegistry): FindMarks {
  return {
    paint: (all, shown) => {
      registry.set("chat-find", new Highlight(...all));
      if (shown) registry.set("chat-find-current", new Highlight(shown));
      else registry.delete("chat-find-current");
    },
    clear: () => {
      registry.delete("chat-find");
      registry.delete("chat-find-current");
    },
    follow: () => () => {},
  };
}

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
  /** Only its style changes: what watches the transcript for new words never hears of it. */
  const cut = (one: HTMLElement, ranges: readonly Range[]) => {
    const boxes = ranges.flatMap((range) => [...range.getClientRects()]).filter((box) => box.width);
    one.hidden = boxes.length === 0;
    if (one.hidden) return;
    const at = host.getBoundingClientRect();
    const left = Math.min(...boxes.map((box) => box.left));
    const top = Math.min(...boxes.map((box) => box.top));
    one.style.left = `${left - at.left}px`;
    one.style.top = `${top - at.top}px`;
    one.style.width = `${Math.max(...boxes.map((box) => box.right)) - left}px`;
    one.style.height = `${Math.max(...boxes.map((box) => box.bottom)) - top}px`;
    const path = boxes.map(
      (box) => `M${box.left - left} ${box.top - top}h${box.width}v${box.height}h${-box.width}z`,
    );
    one.style.clipPath = `path("${path.join("")}")`;
  };
  return {
    paint: (all, shown) => {
      const [every = sheet(false), one = sheet(true)] = sheets();
      cut(
        every,
        all.filter((range) => range !== shown),
      );
      cut(one, shown ? [shown] : []);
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
      return () => {
        moved.disconnect();
        sized.disconnect();
      };
    },
  };
}
