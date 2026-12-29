/** What a field was last sized to, and for which text, hint and width. */
interface Fit {
  readonly value: string;
  readonly hint: string;
  readonly width: number;
  readonly min: number;
  readonly max: number;
  readonly height: number;
}

const fits = new WeakMap<HTMLTextAreaElement, Fit>();

/** What a field was last asked to fit, and how wide it was then: 0 while it is out of sight. */
interface Ask {
  readonly min: number;
  readonly max: number;
  readonly natural: () => number;
  readonly width: number;
}

const asks = new WeakMap<HTMLTextAreaElement, Ask>();

let widths: ResizeObserver | undefined;

/** Fits a field again when its width is another: its window, its pane, or its chat back in sight. */
function watch(field: HTMLTextAreaElement): void {
  if (typeof ResizeObserver === "undefined") return;
  widths ??= new ResizeObserver((entries) => {
    for (const { target } of entries) {
      const changed = target as HTMLTextAreaElement;
      const ask = asks.get(changed);
      const width = changed.clientWidth;
      if (!ask || width === 0 || width === ask.width) continue;
      // The height it gets here is no news for this observer, and in this frame the engine could
      // not tell it either: it would report an error. So it looks away until the next one.
      widths?.unobserve(changed);
      requestAnimationFrame(() => widths?.observe(changed));
      fitTextarea(changed, ask.min, ask.max, ask.natural);
    }
  });
  widths.observe(field);
}

/** Whether the engine sizes a textarea to its words by itself (`field-sizing: content`). */
export const fitsItself = (): boolean =>
  typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");

/**
 * Sizes a textarea to its text, between `min` and `max` pixels. It is measured collapsed, which
 * would also collapse everything laid out around it for that moment: a transcript scrolled to its
 * bottom beside the composer then gets its position clamped for the taller view, lands short of
 * the bottom once the box is back, and its follow pulls it down again on the next streamed frame,
 * a flicker on every keystroke. So the box around the field holds its height while it measures.
 *
 * `natural` is the height of what is drawn over the field while that says more than the field does:
 * the draft with the words dictated so far. That height alone counts then. It is read once for each
 * change, nothing is collapsed, and the box only grows: a word heard differently a moment later
 * does not make it jump back and forth. Where it answers 0 the field is measured as always.
 *
 * Text added to the end can only need more room. When it still fits the box measured for what came
 * before it, or the box is at its tallest already, the height stands and nothing is collapsed: that
 * is nearly every key typed, and it costs one reading instead of laying the chat out three times.
 * An empty field is as tall as its hint, so another hint is measured like another text.
 *
 * Out of sight, as in a chat behind Settings, a field has no width and no words to measure. It keeps
 * its height, and is fitted as it comes back, before that frame is painted; so is one whose window
 * or pane gets narrower. Whoever calls this has nothing to do for either.
 */
export function fitTextarea(
  field: HTMLTextAreaElement,
  min: number,
  max: number,
  natural: () => number = () => 0,
): void {
  const beside = natural();
  const { value, placeholder: hint, clientWidth: width } = field;
  const known = asks.has(field);
  asks.set(field, { min, max, natural, width });
  if (!known) watch(field);
  if (width === 0) return;
  if (beside > 0) {
    const height = `${Math.min(max, Math.max(min, beside))}px`;
    if (field.style.height !== height) field.style.height = height;
    fits.delete(field);
    return;
  }
  const last = fits.get(field);
  if (
    last &&
    last.width === width &&
    (last.hint === hint || value !== "") &&
    last.min === min &&
    last.max === max &&
    field.style.height === `${last.height}px` &&
    value.startsWith(last.value) &&
    (last.height === max || field.scrollHeight <= field.clientHeight)
  ) {
    fits.set(field, { ...last, value });
    return;
  }
  const box = field.parentElement;
  const held = box?.style.height ?? "";
  // The resolved height follows the box's own box-sizing, so writing it back changes nothing.
  if (box) box.style.height = getComputedStyle(box).height;
  field.style.height = "0px";
  const height = Math.min(max, Math.max(min, field.scrollHeight));
  field.style.height = `${height}px`;
  if (box) box.style.height = held;
  fits.set(field, { value, hint, width, min, max, height });
}
