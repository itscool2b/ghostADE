/**
 * What is chosen slides to the next thing chosen: a segment, a tab, the open chat, the open page.
 *
 * Its wash is a box of its own under the words, the chosen thing's `::before` (graphite.css, "What
 * is chosen"), so the choice changes at once, as it always did, and only the wash travels: it starts
 * where the last one stood and springs home. One watcher serves the whole window. It reads the marks
 * the controls already carry for assistive technology, so no control has to know about it.
 */

/** Rows of segments and tabs, and any list that asks: `<nav data-glide>`. */
const GROUPS = ".g-segmented, .g-tabs, [data-glide]";
const MARKS = [
  "aria-selected",
  "aria-pressed",
  "aria-checked",
  "aria-current",
  "data-selected",
  "data-active",
];
/** Further than this it is somewhere else in a long list, and a slide would only be a streak. */
const FAR = 560;
/** Further than this a spring's overshoot shows as a wobble, so it settles without one. */
const NEAR = 180;

export interface GlideBox {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/** Where a wash is drawn, against the box it belongs to: its middle moved by so much, and so much larger. */
export interface GlideOffset {
  readonly x: number;
  readonly y: number;
  readonly wide: number;
  readonly tall: number;
}

const HOME: GlideOffset = { x: 0, y: 0, wide: 1, tall: 1 };

/**
 * How large a part's own px are in the window, from its width there and by itself: a scene of the
 * tour is drawn smaller than it is. `offsetWidth` is a whole number, so a pixel off is only that.
 */
export const glideScale = (shown: number, own: number): number =>
  own > 0 && Math.abs(shown - own) > 1 ? shown / own : 1;

/** A box measured in the window, in the px of a part shown at that scale, which a move there takes. */
export const glideBox = (box: GlideBox, scale: number): GlideBox => ({
  left: box.left / scale,
  top: box.top / scale,
  width: box.width / scale,
  height: box.height / scale,
});

const middle = (box: GlideBox) => [box.left + box.width / 2, box.top + box.height / 2] as const;

/** What puts a wash belonging to `to` where one was drawn on `from`; null when it should not slide. */
export function glideFrom(
  from: GlideBox,
  to: GlideBox,
  leaving: GlideOffset = HOME,
): GlideOffset | null {
  if (from.width < 1 || from.height < 1 || to.width < 1 || to.height < 1) return null;
  const [[fromX, fromY], [toX, toY]] = [middle(from), middle(to)];
  const x = fromX + leaving.x - toX;
  const y = fromY + leaving.y - toY;
  if (Math.abs(x) + Math.abs(y) < 0.5 || Math.hypot(x, y) > FAR) return null;
  return {
    x,
    y,
    wide: (from.width * leaving.wide) / to.width,
    tall: (from.height * leaving.tall) / to.height,
  };
}

/** How much of an offset is left once a share of the way is behind it. */
export const glideLeft = (offset: GlideOffset, share: number): GlideOffset => {
  const left = 1 - share;
  return {
    x: offset.x * left,
    y: offset.y * left,
    wide: 1 + (offset.wide - 1) * left,
    tall: 1 + (offset.tall - 1) * left,
  };
};

const chosen = (value: string | null) => value !== null && value !== "false";
const milliseconds = (value: string) =>
  Number.parseFloat(value) * (value.trim().endsWith("ms") ? 1 : 1000) || 0;

/** Watches every group in the page. Returns what stops it. */
export function glideChosen(page: Document = document): () => void {
  const root = page.documentElement;
  const sliding = new WeakMap<Element, { animation: Animation; offset: GlideOffset }>();
  /** A group of radios does not say what it was: what was checked as the hand came down. */
  const radio = new WeakMap<Element, Element>();

  /** Its wash as it will be, with nothing still fading in or out behind the one that slides. */
  const settle = (element: Element) => {
    for (const animation of element.getAnimations({ subtree: true }))
      if (
        "transitionProperty" in animation &&
        animation.effect instanceof KeyframeEffect &&
        animation.effect.target === element &&
        animation.effect.pseudoElement === "::before"
      )
        animation.finish();
  };

  const slide = (group: Element, from: Element, to: Element) => {
    const style = getComputedStyle(root);
    const duration = milliseconds(style.getPropertyValue("--g-dur-spring"));
    if (duration === 0 || root.dataset.paint === "cpu") return;
    // One that is still on its way is picked up from where it is.
    const last = sliding.get(group);
    const share = last?.animation.effect?.getComputedTiming().progress ?? 1;
    last?.animation.cancel();
    const box = to.getBoundingClientRect();
    const scale = glideScale(box.width, to instanceof HTMLElement ? to.offsetWidth : 0);
    const offset = glideFrom(
      glideBox(from.getBoundingClientRect(), scale),
      glideBox(box, scale),
      last && last.animation.id === "glide" ? glideLeft(last.offset, share) : HOME,
    );
    if (!offset) return;
    settle(from);
    settle(to);
    const near = Math.hypot(offset.x, offset.y) < NEAR;
    const animation = to.animate(
      [
        {
          transform: `translate(${offset.x}px, ${offset.y}px) scale(${offset.wide}, ${offset.tall})`,
        },
        { transform: "none" },
      ],
      {
        id: "glide",
        duration,
        easing: style.getPropertyValue(near ? "--g-ease-spring" : "--g-ease-glide").trim(),
        pseudoElement: "::before",
      },
    );
    sliding.set(group, { animation, offset });
  };

  const observer = new MutationObserver((records) => {
    const moves = new Map<Element, { from?: Element; to?: Element }>();
    for (const { target, attributeName, oldValue } of records) {
      if (!(target instanceof Element) || !attributeName) continue;
      const is = chosen(target.getAttribute(attributeName));
      if (is === chosen(oldValue)) continue;
      const group = target.closest(GROUPS);
      if (!group) continue;
      const move = moves.get(group) ?? {};
      if (is) move.to = target;
      else move.from ??= target;
      moves.set(group, move);
    }
    for (const [group, { from, to }] of moves) if (from?.isConnected && to) slide(group, from, to);
  });
  observer.observe(root, {
    subtree: true,
    attributes: true,
    attributeOldValue: true,
    attributeFilter: MARKS,
  });

  const remember = (event: Event) => {
    const group = event.target instanceof Element ? event.target.closest(".g-segmented") : null;
    const checked = group?.querySelector(".g-segment > input:checked");
    if (group && checked?.parentElement) radio.set(group, checked.parentElement);
  };
  const onChange = (event: Event) => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || input.type !== "radio") return;
    const group = input.closest(".g-segmented");
    const from = group && radio.get(group);
    if (!group || !from || !input.parentElement || from === input.parentElement) return;
    slide(group, from, input.parentElement);
    radio.set(group, input.parentElement);
  };
  page.addEventListener("pointerdown", remember, { capture: true, passive: true });
  page.addEventListener("focusin", remember, { passive: true });
  page.addEventListener("change", onChange);
  return () => {
    observer.disconnect();
    page.removeEventListener("pointerdown", remember, { capture: true });
    page.removeEventListener("focusin", remember);
    page.removeEventListener("change", onChange);
  };
}
