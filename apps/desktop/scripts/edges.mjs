import assert from "node:assert/strict";

/**
 * Every row and column of a terminal stands in the room its well has inside its padding and its
 * border. xterm counts both as room when it is opened in the well itself: the last column and the
 * last row were cut, and the program behind them was told that they are there.
 */
export async function insideWell(page, well, what) {
  const spare = await page.locator(well).evaluate((node) => {
    const own = getComputedStyle(node);
    const at = node.getBoundingClientRect();
    const screen = node.querySelector(".xterm-screen").getBoundingClientRect();
    const taken = (side) =>
      Number.parseFloat(own[`padding${side}`]) + Number.parseFloat(own[`border${side}Width`]);
    return {
      right: at.right - taken("Right") - screen.right,
      bottom: at.bottom - taken("Bottom") - screen.bottom,
    };
  });
  for (const [side, room] of Object.entries(spare))
    assert.ok(room > -0.5, `${what}: the terminal goes ${-room}px over its well's ${side}`);
}

/**
 * What ends or deletes something in a dialog stands apart at the start of its foot, in red ink and
 * with its words on the dialog's own left edge. The foot gives its quiet buttons the second ink,
 * which had taken the red from these.
 */
export async function endsApart(dialog, name) {
  const button = dialog.getByRole("button", { name, exact: true });
  const { red, ink, inset } = await button.evaluate((node) => {
    const probe = document.createElement("i");
    probe.style.color = "var(--g-red)";
    node.after(probe);
    const red = getComputedStyle(probe).color;
    probe.remove();
    const title = node.closest("dialog").querySelector("h2").getBoundingClientRect();
    const words = document.createRange();
    words.selectNodeContents(node);
    return {
      red,
      ink: getComputedStyle(node).color,
      inset: Math.round(words.getBoundingClientRect().left - title.left),
    };
  });
  assert.equal(ink, red, `${name} is not in red ink`);
  assert.ok(Math.abs(inset) <= 1, `${name} starts ${inset}px beside the title's edge`);
}
