import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fitTextarea } from "./fitTextarea";

/** A field of 20px lines, ten letters wide, that counts how often it is collapsed to be measured. */
function field(text: string, columns = 10) {
  let height = "";
  let collapsed = 0;
  const lines = () =>
    (fake.value || fake.placeholder)
      .split("\n")
      .reduce((sum, line) => sum + Math.max(1, Math.ceil(line.length / fake.columns)), 0);
  const fake = {
    value: text,
    placeholder: "",
    columns,
    parentElement: null,
    get clientWidth() {
      return fake.columns * 8;
    },
    get clientHeight() {
      return Number.parseFloat(height) || 0;
    },
    get scrollHeight() {
      return Math.max(lines() * 20, fake.clientHeight);
    },
    style: {
      get height() {
        return height;
      },
      set height(value: string) {
        if (value === "0px") collapsed += 1;
        height = value;
      },
    },
    get collapsed() {
      return collapsed;
    },
  };
  return fake;
}

const fit = (fake: ReturnType<typeof field>, natural?: () => number) =>
  fitTextarea(fake as unknown as HTMLTextAreaElement, 20, 80, natural);

describe("a message box that fits its text", () => {
  beforeEach(() => vi.stubGlobal("getComputedStyle", () => ({ height: "0px" })));
  afterEach(() => vi.unstubAllGlobals());

  it("is measured once, and not again while what is added still fits", () => {
    const box = field("one");
    fit(box);
    expect(box.style.height).toBe("20px");
    for (const text of ["one t", "one tw", "one two"]) {
      box.value = text;
      fit(box);
    }
    expect(box.style.height).toBe("20px");
    expect(box.collapsed).toBe(1);
  });

  it("grows by a line, stops at its tallest, and shrinks back when text is taken out", () => {
    const box = field("one two");
    fit(box);
    box.value = "one two three";
    fit(box);
    expect(box.style.height).toBe("40px");
    box.value = "one two three\n\n\n\n\n";
    fit(box);
    expect(box.style.height).toBe("80px");
    const measured = box.collapsed;
    box.value += "more";
    fit(box);
    expect([box.style.height, box.collapsed]).toEqual(["80px", measured]);
    box.value = "one";
    fit(box);
    expect(box.style.height).toBe("20px");
  });

  it("measures again when longer text replaces several lines, or the box gets wider", () => {
    const box = field("a\nb\nc");
    fit(box);
    expect(box.style.height).toBe("60px");
    box.value = "a longer";
    fit(box);
    expect(box.style.height).toBe("20px");
    box.value = "a longer line";
    fit(box);
    expect(box.style.height).toBe("40px");
    box.columns = 20;
    box.value = "a longer lines";
    fit(box);
    expect(box.style.height).toBe("20px");
  });

  it("fits its hint while it is empty, and measures another hint again", () => {
    const box = field("");
    box.placeholder = "Message it";
    fit(box);
    expect(box.style.height).toBe("20px");
    box.placeholder = "Message it once it has started";
    fit(box);
    expect(box.style.height).toBe("60px");
    box.placeholder = "Message it";
    fit(box);
    expect(box.style.height).toBe("20px");
    // Behind words the hint does not count.
    box.value = "one";
    fit(box);
    const measured = box.collapsed;
    box.placeholder = "Queue a message for it";
    box.value = "one two";
    fit(box);
    expect([box.style.height, box.collapsed]).toEqual(["20px", measured]);
  });

  it("keeps its height out of sight, and is measured as it comes back or gets narrower", () => {
    let tell: (entries: readonly { readonly target: unknown }[]) => void = () => {};
    const watched = new Set<unknown>();
    vi.stubGlobal(
      "ResizeObserver",
      class {
        constructor(changed: typeof tell) {
          tell = changed;
        }
        observe(node: unknown) {
          watched.add(node);
        }
        unobserve(node: unknown) {
          watched.delete(node);
        }
      },
    );
    const frames: (() => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (next: () => void) => frames.push(next));
    const box = field("one\ntwo\nthree");
    fit(box);
    expect([box.style.height, watched.has(box)]).toEqual(["60px", true]);
    // Its chat goes behind Settings, and there its hint changes: nothing is measured.
    box.columns = 0;
    box.placeholder = "Message it";
    const measured = box.collapsed;
    fit(box);
    tell([{ target: box }]);
    expect([box.style.height, box.collapsed]).toEqual(["60px", measured]);
    box.value = "one\ntwo";
    fit(box);
    expect(box.style.height).toBe("60px");
    box.columns = 10;
    tell([{ target: box }]);
    expect(box.style.height).toBe("40px");
    // Its own new height is no news to it, and it looks again from the next frame on.
    expect(watched.has(box)).toBe(false);
    for (const next of frames.splice(0)) next();
    expect(watched.has(box)).toBe(true);
    const settled = box.collapsed;
    tell([{ target: box }]);
    expect(box.collapsed).toBe(settled);
    box.columns = 2;
    tell([{ target: box }]);
    expect(box.style.height).toBe("80px");
  });

  it("makes room for words still being dictated, and gives it back", () => {
    const box = field("one");
    let ghost = 60;
    fit(box, () => ghost);
    expect(box.style.height).toBe("60px");
    ghost = 0;
    box.value = "one two";
    fit(box, () => ghost);
    expect(box.style.height).toBe("20px");
  });

  it("reads dictated words once each, without collapsing, and never jumps back while they change", () => {
    const box = field("one");
    fit(box);
    const measured = box.collapsed;
    let words = 1;
    // What is drawn over the field fills it at least, as an element's scrollHeight does.
    const ghost = () => Math.max(words * 20, box.clientHeight);
    const heights: string[] = [];
    // Heard, two lines, revised to one, three lines, more than there is room for.
    for (words of [1, 2, 1, 3, 9]) {
      fit(box, ghost);
      heights.push(box.style.height);
    }
    expect(heights).toEqual(["20px", "40px", "40px", "60px", "80px"]);
    expect(box.collapsed).toBe(measured);
  });
});
