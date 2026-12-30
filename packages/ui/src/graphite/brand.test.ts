import { existsSync, readdirSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { pixels } from "../../scripts/icon.mts";
import { brandFiles } from "../../scripts/write-brand.mts";
import { LOGO_CAP, LOGO_COLOR, LOGO_EYES, LOGO_TILE, LOGO_UNDER } from "./logoPaths";

const folder = fileURLToPath(new URL("../../../../docs/design/brand/", import.meta.url));
const readme = readFileSync(`${folder}README.md`, "utf8");

describe("the brand's files", () => {
  it.each([...brandFiles()])("%s is what the script draws", (name, drawn) => {
    // Out of date? Run `node packages/ui/scripts/write-brand.mts`.
    const written = readFileSync(folder + name);
    if (typeof drawn === "string") {
      expect(written.toString("utf8")).toBe(drawn);
      return;
    }
    // zlib may pack a picture differently from one Node to the next: its pixels are what counts.
    const [now, then] = [pixels(drawn), pixels(written)];
    expect(`${then.width}x${then.height}`).toBe(`${now.width}x${now.height}`);
    expect(Buffer.compare(then.rgba, now.rgba)).toBe(0);
  });

  it("have the ghost in its own flat colours, its cap in those for the ground it stands on", () => {
    for (const [name, drawn] of brandFiles()) {
      if (typeof drawn !== "string") continue;
      expect(drawn, name).not.toMatch(/<(?:filter|linearGradient|radialGradient|image|text)/);
      const ground = name.endsWith("-on-dark.svg") ? "dark" : "light";
      const parts = [LOGO_UNDER[ground], LOGO_COLOR, LOGO_EYES, LOGO_CAP[ground]];
      const fills = [...drawn.matchAll(/fill="([^"]+)"/g)].map(([, color]) => color);
      const rest = name === "icon.svg" ? [LOGO_TILE] : [];
      // The name comes after the ghost, in a colour of its own.
      if (name === "ghost-ink.svg") expect(fills, name).toEqual(["currentColor"]);
      else expect(fills.slice(0, rest.length + 4), name).toEqual([...rest, ...parts]);
      if (/^(?:lockup|stacked)/.test(name)) expect(parts, name).not.toContain(fills[4]);
    }
  });

  it("are each named by the README, which names no other", () => {
    const named = new Set([...readme.matchAll(/`([\w-]+\.(?:svg|png|jpg))`/g)].map(([, n]) => n));
    const here = readdirSync(folder).filter((name) => name !== "README.md");
    expect([...named].sort()).toEqual(here.sort());
    for (const [name] of brandFiles()) expect(existsSync(folder + name), name).toBe(true);
  });
});
