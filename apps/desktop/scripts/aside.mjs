/**
 * What of a dialog stands out of line: a body that can be pushed sideways, and rows that do not
 * keep the 24px the title keeps on both sides. The foot reaches from edge to edge.
 */
export const aside = (dialog) =>
  dialog.evaluate((box) => {
    const body = box.querySelector(".g-dialog-body");
    if (!body) return ["there is no body"];
    const faults = [];
    if (body.scrollWidth > body.clientWidth)
      faults.push(`the body goes sideways: ${body.scrollWidth} in ${body.clientWidth}`);
    const { left, right } = box.getBoundingClientRect();
    for (const row of body.children) {
      const at = row.getBoundingClientRect();
      if (!at.width || row.matches(":is(.g-dialog-actions, footer):last-child")) continue;
      const room = [at.left - left, right - at.right].map((side) => Math.round(side * 10) / 10);
      if (Math.min(...room) < 23.5)
        faults.push(`${row.className || row.tagName}: ${room.join(" and ")} beside it`);
    }
    return faults;
  });
