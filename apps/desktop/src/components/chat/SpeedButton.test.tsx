import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { ConfigOption } from "../../bindings";
import { speedView } from "../../lib/speed";
import { SpeedButton, SpeedMark, SpeedRow, speedKeys } from "./SpeedButton";

const NOTE = "Costs more of your plan.";
const speeds = (
  names: readonly string[],
  current: string,
  more: Partial<ConfigOption> = {},
): ConfigOption => ({
  id: "speed",
  name: "Speed",
  description: null,
  category: "speed",
  pending: null,
  note: NOTE,
  kind: {
    type: "select",
    current,
    choices: names.map((name) => ({
      value: name.toLowerCase(),
      name,
      description: `About ${name}`,
      group: null,
    })),
  },
  ...more,
});

const bolt = (option: ConfigOption | null, enabled = true, keys = true) =>
  renderToStaticMarkup(
    <SpeedButton
      view={speedView(option ? [option] : [])}
      enabled={enabled}
      onSet={() => {}}
      keys={keys}
    />,
  );
const row = (option: ConfigOption | null) =>
  renderToStaticMarkup(
    <SpeedRow view={speedView(option ? [option] : [])} enabled onSet={() => {}} />,
  );

describe("the bolt beside the model", () => {
  it("is not there where the model has one speed", () => {
    expect(bolt(null)).toBe("");
    expect(bolt(speeds(["Standard"], "standard"))).toBe("");
    expect(row(null)).toBe("");
  });

  it("is a switch between two speeds, and its name says how it stands", () => {
    const off = bolt(speeds(["Standard", "Fast"], "standard"));
    expect(off).toMatch(/<button[^>]*aria-label="Speed: Standard"[^>]*aria-pressed="false"/);
    expect(off).toContain(`aria-description="${NOTE}"`);
    expect(off).toContain('aria-keyshortcuts="Control+Shift+. Meta+Shift+."');
    expect(off).not.toContain("data-filled");
    const on = bolt(speeds(["Standard", "Fast"], "fast"));
    expect(on).toMatch(/aria-label="Speed: Fast"[^>]*aria-pressed="true"/);
    expect(on).toContain("data-filled");
    // It opens standing still: only a press sets it off.
    expect(on).not.toContain("data-turning");
  });

  it("says its keys and what it costs in its tip", () => {
    const tip = /data-tip="([^"]*)"/.exec(bolt(speeds(["Standard", "Fast"], "standard")))?.[1];
    expect(tip).toBe(`Speed: Standard (${speedKeys(false)})\n${NOTE}`);
    expect(speedKeys(true)).toBe("⌘ Shift .");
    // A second bolt for the same chat has no keys of its own, and names none.
    const second = bolt(speeds(["Standard", "Fast"], "standard"), true, false);
    expect(second).not.toContain("aria-keyshortcuts");
    expect(second).toContain('data-tip="Speed: Standard\n');
  });

  it("opens the list where there are three", () => {
    const three = bolt(speeds(["Standard", "Fast", "Ultrafast"], "fast"));
    expect(three).toMatch(/<summary[^>]*aria-label="Speed: Fast"/);
    expect(three).not.toContain("chat-speed-button");
    for (const name of ["Standard", "Fast", "Ultrafast"]) expect(three).toContain(`About ${name}`);
    expect(three).toContain(NOTE);
  });

  it("says why the faster one cannot be had, and offers nothing that would not work", () => {
    const held = speeds(["Standard", "Fast"], "standard", { unavailable: "Not on this plan." });
    const html = bolt(held);
    expect(html).toContain("Fast is not available");
    expect(html).toContain("Not on this plan.");
    expect(html).not.toContain("aria-pressed");
    expect(html).not.toContain(NOTE);
  });

  it("rests grey where it is chosen and paused, and a press goes back", () => {
    const paused = bolt(speeds(["Standard", "Fast"], "fast", { unavailable: "Fast is paused." }));
    expect(paused).toMatch(/aria-label="Speed: Fast, paused"[^>]*aria-pressed="true"/);
    expect(paused).toContain('data-rests=""');
    expect(paused).toContain("Fast is paused.");
  });

  it("waits while the agent starts or stops", () => {
    expect(bolt(speeds(["Standard", "Fast"], "standard"), false)).toMatch(/<button[^>]*disabled/);
  });
});

describe("the row in the model's menu", () => {
  it("has the speeds side by side and one line under them", () => {
    const html = row(speeds(["Standard", "Fast"], "fast"));
    expect(html).toMatch(/data-picker-value="fast"[^>]*aria-pressed="true"/);
    expect(html).toContain(NOTE);
    // The digits are Thinking's, so no speed names one.
    expect(html).not.toContain("Key 1");
  });

  it("holds the faster ones and says why, and lets one that is set go back", () => {
    const held = row(speeds(["Standard", "Fast"], "standard", { unavailable: "Not here." }));
    expect(held).toMatch(/data-picker-value="fast"[^>]*disabled/);
    expect(held).not.toMatch(/data-picker-value="standard"[^>]*disabled/);
    expect(held).toContain('data-test-unavailable="true"');
    expect(held).toContain("Not here.");
    const paused = row(speeds(["Standard", "Fast"], "fast", { unavailable: "Paused." }));
    expect(paused).not.toMatch(/<button[^>]*disabled/);
  });
});

it("a turn that ran fast says so with a small bolt", () => {
  const html = renderToStaticMarkup(<SpeedMark speed="Ultrafast" />);
  expect(html).toContain("Ultrafast");
  expect(html).toContain('title="Speed: Ultrafast"');
  expect(html).toContain("data-filled");
});
