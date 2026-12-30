import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import timelessCss from "../fonts/timeless-sans/index.css?raw";
import agentMarkSource from "./AgentMark.tsx?raw";
import copySource from "./CopyButton.tsx?raw";
import graphiteCss from "./graphite.css?raw";
import keycapSource from "./Keycap.tsx?raw";
import markSource from "./Logo.tsx?raw";
import { LOGO_COLOR } from "./logoPaths";
import logoPathsSource from "./logoPaths.ts?raw";
import loaderSource from "./PixelLoader.tsx?raw";
import pixelsSource from "./pixels.ts?raw";
import statusSource from "./StatusDot.tsx?raw";
import {
  contrastRatio,
  GRAPHITE_COLORS,
  GRAPHITE_DURATIONS,
  GRAPHITE_EASINGS,
  GRAPHITE_LIGHT_COLORS,
  GRAPHITE_STAGGERS,
  relativeLuminance,
} from "./tokens";
import tokensCss from "./tokens.css?raw";
import tokensSource from "./tokens.ts?raw";

const REDUCED = "@media (prefers-reduced-motion: reduce)";
const [rootPart = "", reducedPart = ""] = tokensCss.split(REDUCED);

function declarations(css: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of css.matchAll(/(--g-[\w-]+)\s*:\s*([^;]+);/g)) {
    found.set(match[1] ?? "", (match[2] ?? "").replace(/\s+/g, " ").trim());
  }
  return found;
}

const root = declarations(rootPart.split(':root[data-theme="light"]')[0] ?? "");
const light = declarations(tokensCss.match(/:root\[data-theme="light"\] \{([^}]+)\}/)?.[1] ?? "");

function token(name: string): string {
  const value = root.get(`--g-${name}`);
  if (value === undefined) throw new Error(`--g-${name} is not declared in tokens.css`);
  return value;
}

const SURFACES = ["bg", "surface-1", "surface-2", "surface-3"] as const;

function channels(value: string): readonly [number, number, number, number] {
  const hex = /^#([0-9a-f]{6})$/i.exec(value);
  if (hex?.[1]) {
    const n = Number.parseInt(hex[1], 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255, 1];
  }
  const rgb = /^rgb\((\d+) (\d+) (\d+) \/ ([\d.]+)\)$/.exec(value);
  if (!rgb) throw new Error(`not a #rrggbb or rgb(r g b / a) colour: ${value}`);
  return [Number(rgb[1]), Number(rgb[2]), Number(rgb[3]), Number(rgb[4])];
}

/** `top` composited over the opaque `under`, as `#rrggbb`. */
function over(top: string, under: string): string {
  const [r, g, b, a] = channels(top);
  const [ur, ug, ub] = channels(under);
  return `#${[
    [r, ur],
    [g, ug],
    [b, ub],
  ]
    .map(([t = 0, u = 0]) =>
      Math.round(t * a + u * (1 - a))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

/** Ghost Light and Ghost Dark, the two looks there are, as tokens.css writes them. */
const LOOKS = [
  { name: "light", palette: GRAPHITE_LIGHT_COLORS, tokens: light },
  { name: "dark", palette: GRAPHITE_COLORS, tokens: root },
].map((look) => ({
  ...look,
  color: (name: string) => {
    const value = look.tokens.get(`--g-${name}`);
    if (value === undefined) throw new Error(`--g-${name} is missing in ${look.name}`);
    return value;
  },
}));

describe("Graphite colour tokens", () => {
  it("declares every colour the TypeScript mirror knows, with the same value", () => {
    for (const [name, hex] of Object.entries(GRAPHITE_COLORS)) {
      expect(token(name).toLowerCase(), name).toBe(hex);
    }
    for (const [name, hex] of Object.entries(GRAPHITE_LIGHT_COLORS)) {
      expect(light.get(`--g-${name}`)?.toLowerCase(), `light ${name}`).toBe(hex);
    }
  });

  it("gives the system's light appearance the same values as the chosen one", () => {
    // tokens.css holds light twice: under [data-theme="light"] and under the system's own
    // preference, for a page with no script. Nothing else compares the two.
    const system = declarations(
      tokensCss.match(/:root:not\(\[data-theme="dark"\]\) \{([^}]+)\}/)?.[1] ?? "",
    );
    expect(system.size).toBeGreaterThan(80);
    expect([...system]).toEqual([...light]);
  });

  it("keeps light text, meaningful boundaries and focus readable", () => {
    const colors = GRAPHITE_LIGHT_COLORS;
    for (const surface of [...SURFACES, "surface-4"] as const) {
      for (const fg of ["fg-1", "fg-2", "fg-3", "volt", "green", "red", "warning"] as const) {
        expect(
          contrastRatio(colors[fg], colors[surface]),
          `${fg} on light ${surface}`,
        ).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const palette of [GRAPHITE_COLORS, GRAPHITE_LIGHT_COLORS]) {
      for (const surface of ["surface-1", "surface-2"] as const) {
        for (const role of ["outline", "focus"] as const) {
          expect(
            contrastRatio(palette[role], palette[surface]),
            `${role} on ${surface}`,
          ).toBeGreaterThanOrEqual(3);
        }
      }
      for (const fill of ["primary", "primary-hover", "primary-active"] as const) {
        expect(contrastRatio(palette["on-light"], palette[fill]), fill).toBeGreaterThanOrEqual(4.5);
      }
    }
    // A label's word stands on the grey of a quiet control, wherever that stands.
    for (const { name, palette, color } of LOOKS)
      for (const ground of ["window", "glass-layer", "glass-pop"])
        for (const word of ["green", "red", "warning", "volt"] as const)
          expect(
            contrastRatio(palette[word], over(color("glass-control"), color(ground))),
            `${name}: ${word} on a label over ${ground}`,
          ).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps every grey plain", () => {
    // What may have a hue: the ghost's blue and its cap, what says how something stands, code, a
    // shell's own colours, a diff, marked words and the squares that tell projects apart.
    const coloured =
      /^--g-(ghost(-cap|-under)?|accent(-hover|-active|-line)?|volt|focus|selection|(green|red|warning)(-hover|-line)?|code-(keyword|string|number|type|builtin)|ansi-(bright-)?(red|green|yellow|blue|magenta|cyan)|project-\w+|terminal-(cursor|selection)|diff-(add|del)-(line|word))$/;
    for (const { name, tokens } of LOOKS) {
      let greys = 0;
      for (const [token, value] of tokens) {
        for (const [colour] of value.matchAll(/#[0-9a-f]{6}\b|rgb\([^)]+\)/gi)) {
          if (coloured.test(token)) continue;
          const [r, g, b] = channels(colour);
          expect([g, b], `${name}: ${token} is ${colour}`).toEqual([r, r]);
          greys++;
        }
      }
      expect(greys, name).toBeGreaterThan(50);
    }
  });

  it("writes every text colour as a solid six-digit hex, never with alpha", () => {
    const text = [...root.keys()].filter((name) =>
      /^--g-(fg-\d|on-light|volt|green|red|code-|ansi-|primary)/.test(name),
    );
    expect(text.length).toBeGreaterThan(20);
    for (const name of text) {
      expect(root.get(name), name).toMatch(/^#[0-9a-f]{6}$/);
    }
  });

  it("keeps the tertiary grey at 4.5:1 or better on the page and surfaces 1 to 3", () => {
    for (const surface of SURFACES) {
      const ratio = contrastRatio(GRAPHITE_COLORS["fg-3"], GRAPHITE_COLORS[surface]);
      expect(ratio, `fg-3 on ${surface}`).toBeGreaterThanOrEqual(4.5);
    }
    // #808080, the starting value, failed on surface-3 (4.45:1); the shipped grey keeps a margin.
    expect(contrastRatio("#808080", GRAPHITE_COLORS["surface-3"])).toBeLessThan(4.5);
    expect(contrastRatio(GRAPHITE_COLORS["fg-3"], GRAPHITE_COLORS["surface-3"])).toBeGreaterThan(
      4.7,
    );
  });

  it("keeps every other text colour readable on every surface it sits on", () => {
    for (const surface of [...SURFACES, "surface-4"] as const) {
      for (const fg of ["fg-1", "fg-2", "volt", "green", "red"] as const) {
        const ratio = contrastRatio(GRAPHITE_COLORS[fg], GRAPHITE_COLORS[surface]);
        expect(ratio, `${fg} on ${surface}`).toBeGreaterThanOrEqual(4.5);
      }
    }
    for (const name of [...root.keys()].filter((n) => /^--g-(code|ansi)-/.test(n))) {
      if (name === "--g-ansi-black" || name === "--g-code-bg") continue;
      const hex = root.get(name) ?? "";
      expect(contrastRatio(hex, GRAPHITE_COLORS["surface-1"]), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("gives filled controls dark labels that pass", () => {
    const onLight = GRAPHITE_COLORS["on-light"];
    for (const fill of [
      "primary",
      "primary-hover",
      "primary-active",
      "red",
      "red-hover",
    ] as const) {
      expect(contrastRatio(onLight, GRAPHITE_COLORS[fill]), fill).toBeGreaterThanOrEqual(4.5);
    }
    // White on the red pill would fail, which is why the destructive label is black.
    expect(contrastRatio("#ffffff", GRAPHITE_COLORS.red)).toBeLessThan(4.5);
  });

  it("orders the surface and text ladders", () => {
    const lum = (name: keyof typeof GRAPHITE_COLORS) => relativeLuminance(GRAPHITE_COLORS[name]);
    const surfaces = ["bg", "surface-1", "surface-2", "surface-3", "surface-4"] as const;
    for (let i = 1; i < surfaces.length; i++) {
      expect(lum(surfaces[i] ?? "bg")).toBeGreaterThan(lum(surfaces[i - 1] ?? "bg"));
    }
    expect(lum("fg-1")).toBeGreaterThan(lum("fg-2"));
    expect(lum("fg-2")).toBeGreaterThan(lum("fg-3"));
    expect(lum("fg-3")).toBeGreaterThan(lum("fg-4"));
  });

  it("keeps text readable on Halo glass over the worst plausible window material", () => {
    // A light Acrylic or Mica window is darkest over a black desktop, a dark one lightest over a
    // white desktop. The window tint, a layer and a popover stack on top of that, in that order.
    for (const { name, palette, color: glass } of LOOKS) {
      const material = name === "light" ? "#d4d4d4" : "#3a3a3a";
      const tinted = over(glass("window-tint"), material);
      const layer = over(glass("glass-layer"), tinted);
      const card = over(glass("glass-card"), layer);
      const bases = {
        tinted,
        layer,
        card,
        // A segmented track or a pill inside a grouped card.
        "control on card": over(glass("glass-control"), card),
        bar: over(glass("glass-bar"), layer),
        pop: over(glass("glass-pop"), layer),
        opaque: over(glass("glass-layer"), glass("window")),
      };
      for (const [baseName, base] of Object.entries(bases)) {
        for (const fg of ["fg-1", "fg-2", "fg-3"] as const) {
          expect(
            contrastRatio(palette[fg], base),
            `${name} ${fg} on ${baseName}`,
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("is true white by day and near black by night, with the ghost's own blue in both", () => {
    for (const { name, palette, color } of LOOKS) {
      expect(palette.accent, name).toBe(LOGO_COLOR);
      if (name === "dark") {
        expect(relativeLuminance(palette.bg)).toBeLessThan(0.01);
        continue;
      }
      for (const ground of ["bg", "window", "glass-layer", "glass-pop"])
        expect(color(ground), ground).toBe("#ffffff");
      // Solid: any less, and the system's material with its grain, or the desktop, shows through.
      expect(color("window-tint")).toBe("#ffffff");
      // A shell stands on the chat's own ground.
      expect(color("terminal-bg")).toBe("#ffffff");
    }
  });

  it("gives the native window the same ground, and a title that can be read on it", () => {
    const file = new URL(
      "../../../../apps/desktop/src-tauri/src/native_colors.rs",
      import.meta.url,
    );
    const rust = readFileSync(fileURLToPath(file), "utf8");
    for (const { name, palette, color } of LOOKS) {
      const look = new RegExp(`const ${name.toUpperCase()}: [^{]+\\{([^}]+)\\}`).exec(rust)?.[1];
      const native = (field: string) =>
        `#${(new RegExp(`${field}: \\[([\\d, ]+)\\]`).exec(look ?? "")?.[1] ?? "")
          .split(",")
          .map((part) => Number(part).toString(16).padStart(2, "0"))
          .join("")}`;
      expect(native("window"), `${name} window`).toBe(palette.window);
      expect(native("text"), `${name} text`).toBe(palette["fg-2"]);
      expect(native("pane"), `${name} pane`).toBe(color("glass-layer"));
      expect(contrastRatio(palette["fg-2"], palette.window), name).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("cuts every quiet fill and hairline from one ink", () => {
    for (const { name, color } of LOOKS) {
      const cut = [
        "glass-card",
        "glass-control",
        "glass-control-hover",
        "glass-control-active",
        "chosen",
        "glass-rim",
        "glass-rim-strong",
        "switch-off",
        // What is raised is white by day.
        ...(name === "dark" ? ["glass-raised"] : []),
      ].map((token) => {
        expect(color(token), `${name}: --g-${token}`).toMatch(/^rgb\(\d+ \d+ \d+ \/ 0?\.\d+\)$/);
        return color(token).split("/")[0];
      });
      expect(new Set(cut).size, name).toBe(1);
    }
  });

  it("has one hairline, one card and two shadows, however they are written", () => {
    for (const { name, tokens, color } of LOOKS) {
      const pane = color("glass-layer");
      // Solid, where a line lies over another or code needs a ground of its own.
      expect(color("line"), `${name}: the hairline on a pane`).toBe(over(color("glass-rim"), pane));
      expect(color("code-bg"), `${name}: a card on a pane`).toBe(over(color("glass-card"), pane));
      expect(color("shadow-pop"), `${name}: what floats brings its hairline`).toContain(
        `0 0 0 1px ${color("glass-rim")}`,
      );
      expect(
        [...tokens.keys()].filter((token) => token.startsWith("--g-shadow-")),
        name,
      ).toEqual(["--g-shadow-pop", "--g-shadow-inline"]);
    }
  });

  it("has five corners", () => {
    const corners = [...root].filter(([token]) => token.startsWith("--g-radius-"));
    expect(corners).toEqual([
      ["--g-radius-6", "6px"],
      ["--g-radius-10", "10px"],
      ["--g-radius-14", "14px"],
      ["--g-radius-20", "20px"],
      ["--g-radius-pill", "999px"],
    ]);
  });

  it("marks with colours that read wherever they are put", () => {
    for (const { name, color } of LOOKS) {
      // What stands on the fill: the send button's arrow.
      for (const fill of ["accent", "accent-hover", "accent-active"])
        expect(
          contrastRatio(color("on-accent"), color(fill)),
          `${name}: on ${fill}`,
        ).toBeGreaterThanOrEqual(4.5);
      for (const surface of ["surface-1", "surface-2"])
        expect(
          contrastRatio(color("accent-line"), color(surface)),
          `${name}: accent-line on ${surface}`,
        ).toBeGreaterThanOrEqual(3);
      // Status as a dot or a bar, on the page and in the chosen row of the sidebar.
      for (const dot of ["accent-line", "green-line", "red-line", "warning-line"])
        for (const ground of [color("window"), over(color("chosen"), color("window"))])
          expect(
            contrastRatio(color(dot), ground),
            `${name}: ${dot} on ${ground}`,
          ).toBeGreaterThanOrEqual(3);
      // The chosen row is read on the pane, in the sidebar and in a menu, and on the solid pane
      // of a system that shows nothing through.
      for (const ground of ["glass-layer", "glass-pop", "window", "surface-1"])
        for (const fg of ["fg-1", "fg-2", "fg-3"])
          expect(
            contrastRatio(color(fg), over(color("chosen"), color(ground))),
            `${name}: ${fg} on the chosen row over ${ground}`,
          ).toBeGreaterThanOrEqual(4.5);
      // A chosen option (.g-choice) stands on a card of that pane, its line a step up from fg-3.
      for (const pane of ["glass-layer", "surface-1"])
        for (const fg of ["fg-1", "fg-2"])
          expect(
            contrastRatio(color(fg), over(color("chosen"), over(color("glass-card"), color(pane)))),
            `${name}: ${fg} on a chosen option in a card over ${pane}`,
          ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps code and a shell's text readable where they are set", () => {
    for (const { name, tokens, color } of LOOKS) {
      // A card, and a word of code or a line under the hand on it.
      for (const ground of [color("code-bg"), over(color("glass-control"), color("code-bg"))])
        for (const token of [...tokens.keys()].filter((key) => /^--g-code-(?!bg)/.test(key)))
          expect(
            contrastRatio(tokens.get(token) ?? "", ground),
            `${name}: ${token} on ${ground}`,
          ).toBeGreaterThanOrEqual(4.5);
      expect(
        contrastRatio(color("terminal-fg"), color("terminal-bg")),
        name,
      ).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("measures contrast like WCAG", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21, 5);
    expect(contrastRatio("#777777", "#777777")).toBe(1);
    expect(Number.isNaN(relativeLuminance("red"))).toBe(true);
  });
});

describe("Graphite motion tokens", () => {
  it("mirrors the durations, staggers and easings", () => {
    for (const [name, ms] of Object.entries(GRAPHITE_DURATIONS)) {
      expect(token(`dur-${name}`), name).toBe(`${ms}ms`);
    }
    expect(token("stagger")).toBe(`${GRAPHITE_STAGGERS.word}ms`);
    expect(token("stagger-letter")).toBe(`${GRAPHITE_STAGGERS.letter}ms`);
    expect(token("stagger-row")).toBe(`${GRAPHITE_STAGGERS.row}ms`);
    for (const [name, curve] of Object.entries(GRAPHITE_EASINGS)) {
      const property = name === "ease" ? "ease" : `ease-${name}`;
      expect(token(property).split(" /*")[0], property).toBe(`cubic-bezier(${curve.join(", ")})`);
    }
  });

  it("draws its springs as damped springs, with a curve for an engine without linear()", () => {
    /** Where a spring that has settled to 0.3% by the end stands, a share of the way through. */
    const spring = (ratio: number, t: number) => {
      const decay = 5.8;
      const ring = (decay / ratio) * Math.sqrt(1 - ratio * ratio);
      return 1 - Math.exp(-decay * t) * (Math.cos(ring * t) + (decay / ring) * Math.sin(ring * t));
    };
    const [, supported = ""] = tokensCss.split(
      "@supports (transition-timing-function: linear(0, 1))",
    );
    for (const [name, ratio] of [
      ["spring", 0.74],
      ["bounce", 0.52],
    ] as const) {
      expect(token(`ease-${name}`), name).toBe(token("ease-glide"));
      const drawn = new RegExp(`--g-ease-${name}: linear\\(([^)]+)\\)`).exec(supported)?.[1] ?? "";
      const stops = drawn.split(",").map((stop) => stop.trim().split(/\s+/));
      expect(stops.length, name).toBeGreaterThan(12);
      for (const [value, share] of stops) {
        const t = share ? Number.parseFloat(share) / 100 : Number(value);
        expect(Number(value), `${name} at ${t}`).toBeCloseTo(t === 1 ? 1 : spring(ratio, t), 2);
      }
    }
    expect(token("dur-spring")).toBe(`${GRAPHITE_DURATIONS.spring}ms`);
  });

  it("keeps interface feedback brief and separates it from content cycling", () => {
    for (const key of ["micro", "fast", "base", "panel", "settle", "row", "headline"] as const) {
      expect(GRAPHITE_DURATIONS[key]).toBeGreaterThan(0);
      expect(GRAPHITE_DURATIONS[key]).toBeLessThanOrEqual(250);
    }
    expect(GRAPHITE_DURATIONS.timer).toBeGreaterThan(GRAPHITE_DURATIONS.panel);
  });

  it("stops movement under the OS setting and under the app's own setting alike", () => {
    const [mediaPart = "", appPart = ""] = reducedPart.split(':root:is([data-motion="reduced"]');
    const media = declarations(mediaPart);
    const app = declarations(appPart);
    const moving = ["letter", "panel", "row", "step", "headline", "reveal", "count", "glint"];
    for (const name of moving) {
      expect(media.get(`--g-dur-${name}`), `media ${name}`).toBe("0ms");
      expect(app.get(`--g-dur-${name}`), `app ${name}`).toBe("0ms");
    }
    for (const name of ["stagger", "stagger-letter", "stagger-row"]) {
      expect(media.get(`--g-${name}`), `media ${name}`).toBe("0ms");
      expect(app.get(`--g-${name}`), `app ${name}`).toBe("0ms");
    }
    // Reduced motion makes even small feedback transitions immediate.
    for (const name of ["micro", "fast", "base", "settle", "dim", "shimmer"]) {
      expect(media.get(`--g-dur-${name}`), name).toBe("0ms");
      expect(app.get(`--g-dur-${name}`), name).toBe("0ms");
    }
    expect(graphiteCss).toContain(REDUCED);
    expect(graphiteCss).toContain('[data-motion="off"]');
  });
});

describe("the face", () => {
  const faces = timelessCss.match(/@font-face \{[^}]+\}/g) ?? [];
  const characters = (face: string) =>
    (/unicode-range:([^;]+);/.exec(face)?.[1] ?? "").split(",").map((part) => {
      const [from = "", to = from] = part.trim().replace("U+", "").split("-");
      return [Number.parseInt(from, 16), Number.parseInt(to, 16)] as const;
    });

  it("is Timeless Sans for everything, then Geist for the scripts it lacks", () => {
    expect(graphiteCss).toContain('@import "../fonts/timeless-sans/index.css";');
    expect(token("sans")).toMatch(/^"Timeless Sans", "Geist Variable", /);
    expect(token("display")).toBe("var(--g-sans)");
    expect(token("cut-statement")).toBe('"STYL" 100');
    expect(token("cut-italic")).toBe('"ital" 100');
  });

  it("wears Aside's letter forms on the face itself, in two parts that share no character", () => {
    expect(faces).toHaveLength(2);
    for (const face of faces) {
      expect(face).toContain('font-family: "Timeless Sans";');
      expect(face).toContain("font-weight: 300 800;");
      expect(face).toContain('font-feature-settings: "ss01", "ss05", "ss06", "ss07";');
    }
    const parts = faces.flatMap(characters).sort((a, b) => a[0] - b[0]);
    expect(parts.length).toBeGreaterThan(20);
    for (const [i, part] of parts.entries()) {
      expect(part[1]).toBeGreaterThanOrEqual(part[0]);
      expect(part[0]).toBeGreaterThan(parts[i - 1]?.[1] ?? -1);
    }
  });
});

describe("Graphite stylesheet rules", () => {
  it("imports the tokens and sets type only through the three weight tokens", () => {
    expect(graphiteCss).toContain('@import "./tokens.css";');
    const weights = [...graphiteCss.matchAll(/font-weight:\s*([^;]+);/g)].map((match) =>
      (match[1] ?? "").trim(),
    );
    for (const weight of weights) {
      expect([
        "var(--g-weight-regular)",
        "var(--g-weight-medium)",
        "var(--g-weight-semibold)",
        "var(--g-weight-statement)",
        "inherit",
      ]).toContain(weight);
    }
    // A statement has one weight of its own and one rule wears it. No platform grades it, as each
    // grades the interface's three.
    expect(token("weight-statement")).toBe("500");
    expect(weights.filter((weight) => weight === "var(--g-weight-statement)")).toHaveLength(1);
    expect(tokensCss.match(/--g-weight-statement:/g)).toHaveLength(1);
    // 400, 500 and 600 by default; each platform grades them (macOS a touch heavier, Linux more),
    // always in order and within the face's range.
    expect(token("weight-regular")).toBe("400");
    expect(token("weight-medium")).toBe("500");
    expect(token("weight-semibold")).toBe("600");
    for (const block of tokensCss.matchAll(/:root\[data-os="\w+"\][^{]*\{([^}]+)\}/g)) {
      const weight = (name: string) =>
        Number(new RegExp(`--g-weight-${name}:\\s*(\\d+);`).exec(block[1] ?? "")?.[1]);
      const [regular, medium, semibold] = ["regular", "medium", "semibold"].map(weight);
      expect(regular).toBeGreaterThanOrEqual(400);
      expect(medium).toBeGreaterThan(regular ?? 0);
      expect(semibold).toBeGreaterThan(medium ?? 0);
      expect(semibold).toBeLessThanOrEqual(700);
    }
  });

  it("never transitions all properties and never animates layout", () => {
    expect(graphiteCss).not.toMatch(/transition:\s*all/);
    for (const match of graphiteCss.matchAll(/transition:([^;]+);/g)) {
      const value = match[1] ?? "";
      for (const property of ["width", "height", "top", "left", "margin", "padding"]) {
        expect(value, value).not.toMatch(new RegExp(`(^|[\\s,])${property}\\s`));
      }
    }
  });

  it("never blurs what is behind, and shadows only through the shadow tokens", () => {
    const rest = graphiteCss;
    expect(rest).not.toMatch(/[^-]filter:\s*blur|drop-shadow|text-shadow/);
    // Flat layers, as the Grok Bot app draws them (owner, 17 November 2026): no surface blurs
    // what is behind it.
    expect(rest).not.toMatch(/backdrop-filter/);
    // Token shadows, a ring, or a hairline along one edge (a sheet's head draws its lower one).
    const part = /^(var\(--g-shadow(-[\w-]+)?\)|inset 0 0 0 1px [^,]+|inset 0 -?1px 0 [^,]+|none)$/;
    for (const match of rest.matchAll(/box-shadow:([^;]+);/g)) {
      for (const layer of (match[1] ?? "").split(/,(?![^(]*\))/)) {
        expect(layer.replace(/\s+/g, " ").trim(), match[1]).toMatch(part);
      }
    }
  });

  it("keeps component rules to one class, with states inside :where()", () => {
    const selectors = graphiteCss
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/@keyframes[^{]+\{(?:[^{}]*\{[^}]*\})*[^}]*\}/g, "")
      .match(/(^|\})\s*([^{}@]+)\{/g);
    expect(selectors?.length ?? 0).toBeGreaterThan(100);
    for (const raw of selectors ?? []) {
      const list = raw.replace(/^\}?\s*/, "").replace(/\{$/, "");
      for (const selector of list.split(/,(?![^(]*\))/)) {
        const bare = selector.replace(/:where\([^)]*\)/g, "").replace(/::?[\w-]+(\([^)]*\))?/g, "");
        const classes = bare.match(/\.[\w-]+/g) ?? [];
        // A few deliberate contextual rules (keycap on the white pill) hold two classes.
        expect(classes.length, selector.trim()).toBeLessThanOrEqual(2);
      }
    }
  });

  it("contains no em dash in any Graphite source", () => {
    const sources = {
      agentMarkSource,
      copySource,
      graphiteCss,
      keycapSource,
      loaderSource,
      logoPathsSource,
      markSource,
      pixelsSource,
      statusSource,
      tokensCss,
      tokensSource,
    };
    for (const [name, text] of Object.entries(sources)) {
      expect(text.includes(String.fromCharCode(0x2014)), name).toBe(false);
    }
  });
});
