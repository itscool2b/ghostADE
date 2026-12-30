import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { logoParts } from "@ghost/ui/graphite";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { LaunchArt } from "./LaunchArt";

const stylesheet = readFileSync(
  fileURLToPath(new URL("../drawn-ghost.css", import.meta.url)),
  "utf8",
);

describe("the start screen", () => {
  const markup = renderToStaticMarkup(<LaunchArt />);

  it("is the ghost and nothing else, named for assistive technology", () => {
    expect(markup).toContain('data-testid="launch-art"');
    expect(markup).toContain('role="img"');
    expect(markup).toContain('aria-label="Ghost"');
    expect(markup).not.toMatch(/<image|\.jpg|<figcaption/);
  });

  it("draws the ghost twice in one cell: the line that draws itself and the whole logo over it", () => {
    expect(markup.match(/class="g-ghost[ "]/g)).toHaveLength(2);
    expect(markup).toContain("g-ghost g-ghost-line drawn-ghost-line");
    expect(markup).toContain("g-ghost drawn-ghost-solid");
    for (const [, d] of logoParts()) expect(markup).toContain(d);
  });

  it("stands still where motion is not welcome, with no line left under the ghost", () => {
    expect(stylesheet).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*animation: none/);
    expect(stylesheet).toMatch(/\[data-motion="reduced"\], \[data-motion="off"\]/);
    expect(stylesheet).toMatch(/\.drawn-ghost-line \{\s*display: none;/);
  });
});
