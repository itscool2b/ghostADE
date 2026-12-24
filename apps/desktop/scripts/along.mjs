import assert from "node:assert/strict";
import { paints } from "./painted.mjs";

/**
 * A menu or a list goes along with its button while the open dialog glides to another height
 * (src/lib/along.ts). `start` makes the dialog do so. As it sets off, `popup` is asked for by its
 * `button`, unless it is open already: in every painted frame from then on it stands beside the
 * button, and it is still open where the dialog arrives. With reduced motion the dialog is there at
 * once, and so is the popup.
 */
export async function goesAlong(page, { button, popup, start, what }) {
  await page.evaluate(paints);
  // At rest first: it sets off in the frame after what was done to it, and that may be still to come.
  await page.evaluate(() => window.painted());
  await page.waitForFunction(
    () => !document.querySelector(".g-dialog[open]").hasAttribute("data-gliding"),
  );
  const glides = await page.evaluate(() => !matchMedia("(prefers-reduced-motion: reduce)").matches);
  await page.evaluate(
    ([button, popup, glides]) => {
      const dialog = document.querySelector(".g-dialog[open]");
      const stood = dialog.offsetHeight;
      const gliding = () => dialog.hasAttribute("data-gliding");
      window.wentAlong = null;
      let asked = false;
      const setsOff = async () => {
        const from = dialog.querySelector(button);
        if (asked || !from || (glides ? !gliding() : dialog.offsetHeight === stood)) return;
        asked = true;
        if (!document.querySelector(popup)) {
          from.scrollIntoView({ block: "center" });
          from.click();
        }
        const frames = [];
        for (let going = true; going; ) {
          going = gliding();
          await window.painted();
          const { top, bottom } = from.getBoundingClientRect();
          const list = document.querySelector(popup);
          // Its place as it is laid out: it still grows into it.
          const under = list && list.offsetTop - bottom;
          const over = list && top - list.offsetTop - list.offsetHeight;
          frames.push({ top, away: list && Math.max(under, over) });
        }
        window.wentAlong = frames;
      };
      new MutationObserver(setsOff).observe(dialog, { attributeFilter: ["data-gliding"] });
      new ResizeObserver(setsOff).observe(dialog);
    },
    [button, popup, glides],
  );
  await start();
  await page.waitForFunction(() => window.wentAlong !== null);
  const frames = await page.evaluate(() => window.wentAlong);
  const tops = frames.map(({ top }) => top);
  assert.equal(
    Math.max(...tops) - Math.min(...tops) > 8,
    glides,
    `${what}: its button ${glides ? "moves meanwhile" : "is there at once"}`,
  );
  assert.deepEqual(
    frames.filter(({ away }) => away === null || Math.abs(away - 4) > 1),
    [],
    `${what}: it stands beside its button in all ${frames.length} frames`,
  );
}
