/** What a keyframe says beside the properties it changes. */
const ABOUT: ReadonlySet<string> = new Set(["offset", "easing", "composite"]);

/** The way a part was last sent on, for as long as it is on it. */
const last = new WeakMap<Element, Animation>();

const named = (property: string) =>
  property.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);

/**
 * Sends a part of the window on its way: `Element.animate`, for all that can be pressed or read.
 *
 * Chromium starts a way with the style it kept from the one before. When a dialog was open in
 * between, that can be the style of what stands behind a dialog, inert: the part arrives and looks
 * right, and answers neither the pointer nor the keyboard until something else touches its style. It
 * happens when the browser throws the last way away before the dialog closes, so now and then
 * (Chromium 153 and Edge 159, 24 December 2026). A part therefore names what it changes for as long
 * as it does, and has its style worked out anew at both ends.
 */
export function send(
  part: HTMLElement | SVGElement,
  frames: Keyframe[],
  timing: KeyframeAnimationOptions,
): Animation {
  const changes = new Set(frames.flatMap((frame) => Object.keys(frame)));
  part.style.willChange = [...changes]
    .filter((name) => !ABOUT.has(name))
    .map(named)
    .join(", ");
  const way = part.animate(frames, timing);
  last.set(part, way);
  const over = () => {
    if (last.get(part) !== way) return;
    last.delete(part);
    part.style.willChange = "";
  };
  way.finished.then(over, over);
  return way;
}
