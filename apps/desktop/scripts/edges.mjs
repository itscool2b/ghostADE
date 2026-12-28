import assert from "node:assert/strict";

/**
 * Every row and column of a terminal stands in the room its well has inside its padding and its
 * border. xterm counts both as room when it is opened in the well itself: the last column and the
 * last row were cut, and the program behind them was told that they are there. How much is cut goes
 * by the window's size, so the box it is opened in is asked as well.
 */
export async function insideWell(page, well, what) {
  const { counted, right, bottom } = await page.locator(well).evaluate((node) => {
    const taken = (box, side) => {
      const style = getComputedStyle(box);
      const [padding, border] = [style[`padding${side}`], style[`border${side}Width`]];
      return Number.parseFloat(padding) + Number.parseFloat(border);
    };
    const box = node.querySelector(".xterm").parentElement;
    const at = node.getBoundingClientRect();
    const screen = node.querySelector(".xterm-screen").getBoundingClientRect();
    return {
      counted: taken(box, "Right") + taken(box, "Bottom"),
      right: at.right - taken(node, "Right") - screen.right,
      bottom: at.bottom - taken(node, "Bottom") - screen.bottom,
    };
  });
  assert.equal(counted, 0, `${what}: the terminal counts ${counted}px of its box's edge as room`);
  assert.ok(right > -0.5, `${what}: the terminal goes ${-right}px over its well's right edge`);
  assert.ok(bottom > -0.5, `${what}: the terminal goes ${-bottom}px over its well's foot`);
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
