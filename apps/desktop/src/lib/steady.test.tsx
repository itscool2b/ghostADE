import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { Held, steady } from "./steady";

interface Props {
  readonly title: string;
  readonly onStop?: () => string;
  readonly panel?: { readonly open: boolean; readonly onToggle: () => string };
  readonly rows?: readonly string[];
  readonly state?: { readonly shown: number; readonly other: number };
  readonly nameOf?: () => string;
  readonly api?: { readonly draft: () => string; readonly onSaved?: () => string };
}

const state = (shown: number, other: number) => ({ shown, other });

const Panel = steady(function Panel({ title, onStop }: Props) {
  return <p title={title}>{onStop ? "can stop" : "runs on"}</p>;
});

describe("a component's props, held for as long as they say the same", () => {
  it("takes a handler written anew for the same one, and calls the newest", () => {
    const held = new Held<Props>({ title: "a" });
    const first = held.hand({ title: "a", onStop: () => "first" });
    const props = { title: "a", onStop: () => "second" };
    const second = held.hand(props);
    expect(second.onStop).toBe(first.onStop);
    held.newest = props;
    expect(first.onStop?.()).toBe("second");
  });

  it("says when a handler comes or goes, for that is drawn", () => {
    const held = new Held<Props>({ title: "a" });
    expect(held.hand({ title: "a" }).onStop).toBeUndefined();
    expect(held.hand({ title: "a", onStop: () => "" }).onStop).toBeTypeOf("function");
    expect(held.hand({ title: "a", onStop: undefined }).onStop).toBeUndefined();
  });

  it("compares a handful of settings by what it holds", () => {
    const held = new Held<Props>({ title: "a" });
    const panel = (open: boolean, word: string) => ({ open, onToggle: () => word });
    const first = held.hand({ title: "a", panel: panel(false, "one") });
    const same = held.hand({ title: "a", panel: panel(false, "two") });
    expect(same.panel).toBe(first.panel);
    const props = { title: "a", panel: panel(true, "three") };
    const other = held.hand(props);
    expect(other.panel).not.toBe(first.panel);
    expect(other.panel?.open).toBe(true);
    held.newest = props;
    expect(first.panel?.onToggle()).toBe("three");
    expect(held.hand({ title: "a" }).panel).toBeUndefined();
  });

  it("hands a thing with methods on as it is, for others know it by its identity", () => {
    const held = new Held<Props>({ title: "a" });
    const api = { draft: () => "one", onSaved: () => "two" };
    expect(held.hand({ title: "a", api }).api).toBe(api);
    expect(held.hand({ title: "a", api }).api).toBe(api);
    const other = { ...api };
    expect(held.hand({ title: "a", api: other }).api).toBe(other);
  });

  it("copies no settings that call nothing back", () => {
    const held = new Held<{ size: { wide: boolean } }>({ size: { wide: true } });
    const size = { wide: true };
    expect(held.hand({ size }).size).toBe(size);
    expect(held.hand({ size: { wide: true } }).size).toBe(size);
  });

  it("takes a prop for the same while the part that is drawn from is", () => {
    const held = new Held<Props>({ title: "a" }, { state: (value) => [value.shown] });
    const first = state(1, 1);
    expect(held.hand({ title: "a", state: first }).state).toBe(first);
    expect(held.hand({ title: "a", state: state(1, 2) }).state).toBe(first);
    const second = state(2, 2);
    expect(held.hand({ title: "a", state: second }).state).toBe(second);
    expect(held.hand({ title: "a" }).state).toBeUndefined();
    const third = state(2, 3);
    expect(held.hand({ title: "a", state: third }).state).toBe(third);
  });

  it("leaves everything else as it is handed over", () => {
    const held = new Held<Props>({ title: "a" });
    const rows = ["x"];
    const nameOf = () => "x";
    const element = <b>x</b>;
    const handed = held.hand({ title: "b", rows, nameOf });
    expect(handed.title).toBe("b");
    expect(handed.rows).toBe(rows);
    expect(handed.nameOf).toBe(nameOf);
    const shown = new Held<{ note: typeof element }>({ note: element });
    expect(shown.hand({ note: element }).note).toBe(element);
    expect(shown.hand({ note: <b>x</b> }).note).not.toBe(element);
  });

  it("draws what the component draws", () => {
    expect(renderToStaticMarkup(<Panel title="a" onStop={() => ""} />)).toBe(
      '<p title="a">can stop</p>',
    );
  });
});
