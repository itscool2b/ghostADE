import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { logoSide } from "./AgentMark";
import { BotMark } from "./BotMark";
import chatgpt from "./bot-logos/chatgpt.png?inline";
import claude from "./bot-logos/claude.png?inline";
import grokBot from "./bot-logos/grok-bot.png?inline";
import hermes from "./bot-logos/hermes.svg?raw";
import instinct from "./bot-logos/instinct.png?inline";
import muse from "./bot-logos/muse.png?inline";
import openclaw from "./bot-logos/openclaw.svg?raw";
import poke from "./bot-logos/poke.jpg?inline";
import { ASSISTANTS, BOTS, type BotId, botKind, botNamed } from "./bots";

const mark = (bot: BotId, size?: number) =>
  renderToStaticMarkup(createElement(BotMark, size === undefined ? { bot } : { bot, size }));

const bytesOf = (address: string) =>
  Uint8Array.from(atob(address.split(",")[1] ?? ""), (char) => char.charCodeAt(0));

/** A PNG's width and height, read from its header. */
const pngSize = (address: string) => {
  const bytes = bytesOf(address);
  const view = new DataView(bytes.buffer);
  expect([...bytes.slice(1, 4)].map((byte) => String.fromCharCode(byte)).join("")).toBe("PNG");
  return [view.getUint32(16), view.getUint32(20)];
};

/** A JPEG's width and height, read from its frame header (the first SOF segment). */
const jpegSize = (address: string) => {
  const bytes = bytesOf(address);
  const view = new DataView(bytes.buffer);
  expect(view.getUint16(0)).toBe(0xffd8);
  for (let at = 2; at < bytes.length; at += 2 + view.getUint16(at + 2)) {
    const marker = view.getUint16(at);
    // SOF0 to SOF15, without the three in between that are tables.
    if (marker >= 0xffc0 && marker <= 0xffcf && ![0xffc4, 0xffc8, 0xffcc].includes(marker)) {
      return [view.getUint16(at + 7), view.getUint16(at + 5)];
    }
  }
  return [0, 1];
};

describe("the assistants linked as bots", () => {
  it("names eight, each once, and four that stand for them in a picture", () => {
    expect(ASSISTANTS.map((bot) => bot.id)).toEqual([
      "grok",
      "muse",
      "instinct",
      "hermes",
      "openclaw",
      "poke",
      "dots",
      "claude",
    ]);
    expect(new Set(ASSISTANTS.map((bot) => bot.name)).size).toBe(ASSISTANTS.length);
    // The website's phone and setup's map draw these, and only these.
    expect(BOTS.map((bot) => bot.id)).toEqual(["grok", "muse", "hermes", "openclaw"]);
  });

  it("knows an assistant by the id its link records, and none by a word of something newer", () => {
    for (const bot of ASSISTANTS) expect(botKind(bot.id)).toBe(bot);
    for (const id of ["", "Grok", "other", "chatgpt", null, undefined]) {
      expect(botKind(id)).toBeNull();
    }
  });

  it("finds the assistant a link's name names, and none in a name of the owner's own", () => {
    expect(botNamed("Grok Bot")).toBe("grok");
    expect(botNamed("my grok")).toBe("grok");
    expect(botNamed("Muse")).toBe("muse");
    expect(botNamed("Hermes at home")).toBe("hermes");
    expect(botNamed("OpenClaw")).toBe("openclaw");
    expect(botNamed("open claw")).toBe("openclaw");
    expect(botNamed("Poke")).toBe("poke");
    expect(botNamed("My ChatGPT dots")).toBe("dots");
    expect(botNamed("Claude on my phone")).toBe("claude");
    expect(botNamed("Research bot")).toBeNull();
    expect(botNamed("")).toBeNull();
    // A word that only begins like one of them is somebody's own name for something else.
    expect(botNamed("Pokemon helper")).toBeNull();
    expect(botNamed("Dotsy")).toBeNull();
    // Every default name finds its own assistant.
    for (const bot of ASSISTANTS) expect(botNamed(bot.name)).toBe(bot.id);
  });

  it("shows every assistant but OpenClaw as its own app icon, each filling the tile", () => {
    const sources = new Set<string>();
    const icons = ASSISTANTS.map((bot) => bot.id).filter((bot) => bot !== "openclaw");
    for (const bot of icons) {
      const html = mark(bot, 28);
      expect(html).toContain(`data-bot="${bot}"`);
      expect(html).toContain('data-app-icon=""');
      expect(html).toContain('width="28" height="28"');
      // Never another company's mark or a coding agent's plate.
      expect(html).not.toContain("data-agent=");
      expect(html).not.toContain("<svg");
      const source = html.match(/src="([^"]+)"/)?.[1] ?? "";
      expect(source).not.toBe("");
      sources.add(source);
    }
    expect(sources.size).toBe(7);
  });

  it("keeps OpenClaw's lobster inside the tile, with the agent marks' clear space", () => {
    const html = mark("openclaw", 36);
    expect(html).not.toContain("data-app-icon");
    expect(html).toContain(`width="${logoSide(36)}" height="${logoSide(36)}"`);
    expect(html).toContain('src="data:image/svg+xml,');
  });

  it("keeps the tile between 12 and 64px and its name for a pointer", () => {
    expect(mark("grok", 4)).toContain("width:12px;height:12px");
    expect(mark("muse", 200)).toContain("width:64px;height:64px");
    expect(mark("hermes")).toContain('title="Hermes"');
    expect(mark("grok")).toContain('aria-hidden="true"');
  });

  it("waits with its picture until it is nearly in view only where a page asks for it", () => {
    const html = renderToStaticMarkup(createElement(BotMark, { bot: "muse", lazy: true }));
    // Before the address: some browsers begin to fetch as soon as they have that.
    expect(html).toMatch(/ loading="lazy" src=/);
    expect(mark("muse")).not.toContain("loading=");
  });

  it("stores the raster icons square and sharp at the largest tile on a 2x screen", () => {
    for (const [width, height] of [
      ...[grokBot, muse, instinct, chatgpt, claude].map(pngSize),
      jpegSize(poke),
    ]) {
      expect(width).toBe(height);
      expect(width).toBeGreaterThanOrEqual(128);
      expect(width).toBeLessThanOrEqual(512);
    }
  });

  it("stores Hermes' icon as a still picture that runs and loads nothing", () => {
    expect(hermes).toMatch(
      /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox="0 0 1024 1024">/,
    );
    expect(hermes).not.toMatch(/<(script|style|animate|animateTransform|image|foreignObject|a)\b/);
    expect(hermes).not.toMatch(/\bon[a-z]+=|href=|https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
    // Its own rounded corners are the only reference.
    expect(hermes.match(/url\(#[^)]+\)/g)).toEqual(["url(#icon-silhouette)"]);
  });

  it("stores OpenClaw's mark as a still picture that runs and loads nothing", () => {
    expect(openclaw).toMatch(/^<svg [^>]*role="img"[^>]*aria-label="OpenClaw"/);
    expect(openclaw).toContain("<title>OpenClaw</title>");
    // Its own gradient is the only reference; no script, style, animation, raster or link.
    expect(openclaw).not.toMatch(
      /<(script|style|animate|animateTransform|image|foreignObject|a)\b/,
    );
    expect(openclaw).not.toMatch(/\bon[a-z]+=|href=|https?:\/\/(?!www\.w3\.org\/2000\/svg)/);
    expect(openclaw.match(/url\(#[^)]+\)/g)?.every((use) => use === "url(#lobster-gradient)")).toBe(
      true,
    );
  });
});
