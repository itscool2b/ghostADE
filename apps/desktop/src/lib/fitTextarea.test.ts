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
});
