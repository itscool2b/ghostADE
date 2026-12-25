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

/** Whether the engine sizes a textarea to its words by itself (`field-sizing: content`). */
export const fitsItself = (): boolean =>
  typeof CSS !== "undefined" && CSS.supports("field-sizing", "content");

/**
 * Sizes a textarea to its text, between `min` and `max` pixels. It is measured collapsed, which
 * would also collapse everything laid out around it for that moment: a transcript scrolled to its
 * bottom beside the composer then gets its position clamped for the taller view, lands short of
 * the bottom once the box is back, and its follow pulls it down again on the next streamed frame,
 * a flicker on every keystroke. So the box around the field holds its height while it measures.
 * `natural` adds another height the field must fit (dictation's ghost text).
 *
 * Text added to the end can only need more room. When it still fits the box measured for what came
 * before it, or the box is at its tallest already, the height stands and nothing is collapsed: that
 * is nearly every key typed, and it costs one reading instead of laying the chat out three times.
 * An empty field is as tall as its hint, so another hint is measured like another text.
 */
export function fitTextarea(
  field: HTMLTextAreaElement,
  min: number,
  max: number,
  natural: () => number = () => 0,
): void {
  const beside = natural();
  const { value, placeholder: hint, clientWidth: width } = field;
  const last = beside > 0 ? undefined : fits.get(field);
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
  const height = Math.min(max, Math.max(min, field.scrollHeight, natural()));
  field.style.height = `${height}px`;
  if (box) box.style.height = held;
  if (beside > 0) fits.delete(field);
  else fits.set(field, { value, hint, width, min, max, height });
}
