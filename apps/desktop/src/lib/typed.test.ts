import { describe, expect, it } from "vitest";
import { holdsWords } from "./typed";

describe("holdsWords", () => {
  it("wants every word that is typed, in any order, ignoring case", () => {
    expect(holdsWords("Make the sidebar easier to scan", "sidebar")).toBe(true);
    expect(holdsWords("Make the sidebar easier to scan", "Scan SIDE")).toBe(true);
    expect(holdsWords("Make the sidebar easier to scan", "take the tour")).toBe(false);
    expect(holdsWords("src/components/Sidebar.tsx", "components/side")).toBe(true);
  });

  it("asks nothing of a row while nothing is typed, or only spaces", () => {
    expect(holdsWords("Make the sidebar easier to scan", "")).toBe(true);
    expect(holdsWords("Make the sidebar easier to scan", "  ")).toBe(true);
    expect(holdsWords("Make the sidebar easier to scan", " scan ")).toBe(true);
  });
});
