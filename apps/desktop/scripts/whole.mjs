/**
 * Waits until all of an element can be seen and pressed: no scroller cuts it and nothing lies over
 * it, from its top edge to its bottom one. A click brings a button into view by itself, and an
 * element counts as visible by a sliver of it, so neither notices a button a person has to look for.
 */
export async function whole(locator) {
  await locator.page().waitForFunction(
    (element) => {
      const box = element.getBoundingClientRect();
      const x = (box.left + box.right) / 2;
      return [box.top + 2, (box.top + box.bottom) / 2, box.bottom - 2].every((y) =>
        element.contains(document.elementFromPoint(x, y)),
      );
    },
    await locator.elementHandle(),
  );
}
