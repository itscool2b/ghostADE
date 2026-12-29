import { GRAPHITE_THEMES } from "@ghost/ui/graphite";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AppearancePreference } from "../../bindings";
import { AppearanceModes, useModes } from "./AppearanceModes";

const worn = vi.hoisted(() => ({ look: "light" as "light" | "dark" }));
vi.mock("../../lib/hooks", () => ({ useResolvedAppearance: () => worn.look }));

afterEach(() => {
  worn.look = "light";
});

const markup = (value: AppearancePreference, disabled = false) =>
  renderToStaticMarkup(<AppearanceModes value={value} disabled={disabled} onChange={() => {}} />);

/** What the hook gives a page, handed out of the one that asks. */
let given: ReturnType<typeof useModes> | undefined;
function Asks({
  value,
  onChange,
}: {
  readonly value: AppearancePreference;
  readonly onChange: (mode: AppearancePreference) => void;
}) {
  given = useModes(value, onChange);
  return null;
}

/** The radios of the group, as they are written. */
const radios = (html: string) =>
  [...html.matchAll(/<input[^>]*>/g)].map(([input]) => ({
    group: /name="([^"]+)"/.exec(input)?.[1],
    value: /value="([^"]+)"/.exec(input)?.[1],
    on: input.includes('checked=""'),
  }));

describe("light or dark, as two pictures", () => {
  it("offers Light and Dark, each a picture of the window in that look", () => {
    const html = markup("light");
    expect(radios(html)).toEqual([
      { group: "settings-appearance", value: "light", on: true },
      { group: "settings-appearance", value: "dark", on: false },
    ]);
    const names = [...html.matchAll(/class="g-choice-name">([^<]+)</g)];
    expect(names.map(([, name]) => name)).toEqual(["Light", "Dark"]);
    expect(html).toContain('<legend class="sr-only">Appearance</legend>');
    // Painted from the look it shows, whatever the page wears.
    for (const look of ["light", "dark"] as const) {
      const [, picture = ""] = html.split(`data-testid="appearance-${look}"`);
      const [first] = picture.split("</label>");
      expect(first).toContain(`data-appearance="${look}"`);
      expect(first).toContain(`--swatch-window:${GRAPHITE_THEMES[look].window}`);
    }
  });

  it("marks what is chosen, and what is worn while Ghost follows the computer", () => {
    const marked = (value: AppearancePreference) =>
      radios(markup(value))
        .filter(({ on }) => on)
        .map((radio) => radio.value);
    expect(marked("light")).toEqual(["light"]);
    expect(marked("dark")).toEqual(["dark"]);
    expect(marked("system")).toEqual(["light"]);
    worn.look = "dark";
    expect(marked("system")).toEqual(["dark"]);
    // A choice of its own stays marked, whatever the computer wears.
    expect(marked("light")).toEqual(["light"]);
  });

  it("hears a press on the look that is worn only while following, where it is a choice", () => {
    const heard: string[] = [];
    const modes = (value: AppearancePreference) => {
      renderToStaticMarkup(<Asks value={value} onChange={(mode) => heard.push(mode)} />);
      if (!given) throw new Error("not drawn");
      return given;
    };
    modes("system")("light").onClick?.();
    expect(heard).toEqual(["light"]);
    // The other one is a change, which a radio tells of itself.
    expect(modes("system")("dark").onClick).toBeUndefined();
    modes("system")("dark").onChange();
    expect(heard).toEqual(["light", "dark"]);
    // Chosen already, it is chosen.
    expect(modes("light")("light").onClick).toBeUndefined();
  });

  it("takes nothing while the preferences are read", () => {
    expect(markup("system", true)).toMatch(/<fieldset class="appearance-modes" disabled=""/);
    expect(markup("system")).not.toMatch(/<fieldset[^>]*disabled/);
  });
});
