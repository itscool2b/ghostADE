import assert from "node:assert/strict";

/**
 * A menu or a list goes along with its button while the open dialog glides to another height
 * (src/lib/along.ts). `start` makes the dialog do so. As it sets off, `popup` is asked for by its
 * `button`, unless it is open already: in every painted frame from then on it stands beside the
 * button, and it is still open where the dialog arrives.
 */
export async function goesAlong(page, { button, popup, start, what }) {
  await page.evaluate(
    ([button, popup]) => {
      const dialog = document.querySelector(".g-dialog[open]");
      const painted = () =>
        new Promise((done) => {
          requestAnimationFrame(() => {
            const { port1, port2 } = new MessageChannel();
            port1.onmessage = done;
            port2.postMessage(null);
          });
        });
      window.wentAlong = new Promise((done) => {
        const gliding = () => dialog.hasAttribute("data-gliding");
        const setsOff = new MutationObserver(async () => {
          const from = dialog.querySelector(button);
          if (!from || !gliding()) return;
          setsOff.disconnect();
          if (!document.querySelector(popup)) {
            from.scrollIntoView({ block: "center" });
            from.click();
          }
          const frames = [];
          for (let going = true; going; ) {
            going = gliding();
            await painted();
            const { top, bottom } = from.getBoundingClientRect();
            const list = document.querySelector(popup);
            // Its place as it is laid out: it still grows into it.
            const under = list && list.offsetTop - bottom;
            const over = list && top - list.offsetTop - list.offsetHeight;
            frames.push({ top, away: list && Math.max(under, over) });
          }
          done(frames);
        });
        setsOff.observe(dialog, { attributeFilter: ["data-gliding"] });
      });
    },
    [button, popup],
  );
  await start();
  const frames = await page.evaluate(() => window.wentAlong);
  const tops = frames.map(({ top }) => top);
  assert.ok(Math.max(...tops) - Math.min(...tops) > 8, `${what}: its button moves meanwhile`);
  assert.deepEqual(
    frames.filter(({ away }) => away === null || Math.abs(away - 4) > 1),
    [],
    `${what}: it stands beside its button in all ${frames.length} frames`,
  );
}
