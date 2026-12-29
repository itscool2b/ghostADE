/**
 * The source of a page script that reads the page as each of its frames is painted. `make` runs once,
 * before the page's own scripts, and gives the reader, which is called with the frame's time.
 *
 * A reader called by `requestAnimationFrame` alone sees what nobody does: the page's own
 * ResizeObservers answer after it, and what they put right (a transcript's rows, a dialog's height)
 * is right by the time the frame is painted. They answer in the first round of a frame, and what
 * they gave a new size (a terminal's canvas) in the second. A part laid out deeper than those is
 * asked about in the third, so the reader hangs on such a part.
 * Usage: page.addInitScript({ content: painted(make) })
 */
export const painted = (make) => `(${hang})(${make})`;

/**
 * The same for a script that goes from one frame to the next: `await window.painted()` comes back in
 * the next one, as it is painted. Usage: await page.evaluate(paints)
 */
export const paints = `window.painted || ${painted(() => {
  const waiting = [];
  window.painted = () => new Promise((done) => waiting.push(done));
  return () => {
    for (const done of waiting.splice(0)) done();
  };
})}`;

function hang(make) {
  const read = make();
  const shallow = document.createElement("div");
  shallow.style.cssText = "position: fixed; width: 1px; height: 0; visibility: hidden";
  const below = (part, levels) => {
    let deep = part;
    for (let level = 0; level < levels; level += 1) {
      deep.append(document.createElement("div"));
      deep = deep.firstChild;
    }
    return deep;
  };
  const deep = below(shallow, 24);
  const deepest = below(deep, 24);
  const change = (part) => {
    part.style.width = part.style.width === "1px" ? "2px" : "1px";
  };
  let now = 0;
  new ResizeObserver(() => change(deep)).observe(shallow);
  new ResizeObserver(() => change(deepest)).observe(deep);
  new ResizeObserver(() => read(now)).observe(deepest);
  const look = (time) => {
    now = time;
    if (!shallow.isConnected) document.documentElement.append(shallow);
    change(shallow);
    requestAnimationFrame(look);
  };
  requestAnimationFrame(look);
}
