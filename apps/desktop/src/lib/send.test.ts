import { describe, expect, it } from "vitest";
import { send } from "./send";

/** A part whose ways end when the test says so. */
function standIn() {
  const ends: { arrive: () => void; cut: () => void }[] = [];
  const part = {
    style: { willChange: "" },
    animate: () => {
      let arrive = () => {};
      let cut = () => {};
      const finished = new Promise<void>((done, stop) => {
        arrive = done;
        cut = () => stop(new Error("cut short"));
      });
      ends.push({ arrive, cut });
      return { finished };
    },
  };
  return { part: part as unknown as HTMLElement, style: part.style, ends };
}

const settle = () => new Promise((done) => setTimeout(done));
const SLIDE = [{ opacity: 0, transform: "translate(24px, 0px)" }, { transform: "none" }];

describe("a part sent on its way", () => {
  it("names what it changes for as long as it does, or Chromium may leave it inert", async () => {
    const { part, style, ends } = standIn();
    send(part, SLIDE, { duration: 240 });
    expect(style.willChange).toBe("opacity, transform");
    ends[0]?.arrive();
    await settle();
    expect(style.willChange).toBe("");
  });

  it("names properties as a stylesheet does, and nothing that only says how", () => {
    const { part, style } = standIn();
    send(part, [{ strokeDashoffset: 1, offset: 0, easing: "linear" }, { strokeDashoffset: 0 }], {});
    expect(style.willChange).toBe("stroke-dashoffset");
  });

  it("keeps the name when it is sent another way, until that one ends", async () => {
    const { part, style, ends } = standIn();
    send(part, SLIDE, {});
    ends[0]?.cut();
    send(part, [{ transform: "translate(8px, 0px)" }, { transform: "none" }], {});
    await settle();
    expect(style.willChange).toBe("transform");
    ends[1]?.cut();
    await settle();
    expect(style.willChange).toBe("");
  });
});
