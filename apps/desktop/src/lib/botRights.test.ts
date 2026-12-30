import { describe, expect, it } from "vitest";
import type { RemoteBotRights } from "../bindings";
import {
  coherent,
  FIRST_RIGHTS,
  has,
  missing,
  projectsLabel,
  RIGHTS,
  rightLine,
  USUAL_RIGHTS,
  withRight,
} from "./botRights";

const all: RemoteBotRights = {
  read_only: false,
  full: true,
  ship: true,
  ship_unasked: true,
  approve: true,
  forms: true,
  full_access: true,
  projects: ["project-web"],
  day_limit: 5,
};

describe("what a bot may do", () => {
  it("is chats and nothing else for a new link", () => {
    expect(RIGHTS.filter((right) => has(USUAL_RIGHTS, right.id)).map((right) => right.id)).toEqual([
      "chats",
    ]);
    expect(USUAL_RIGHTS.projects).toBeNull();
    expect(USUAL_RIGHTS.day_limit).toBeNull();
  });

  it("is asked in the card without the two that are dangerous", () => {
    expect(FIRST_RIGHTS).toEqual(["chats", "full", "ship", "approve"]);
    // The table's order is the order both screens show.
    const order = RIGHTS.map((right) => right.id);
    expect([...FIRST_RIGHTS].sort((a, b) => order.indexOf(a) - order.indexOf(b))).toEqual(
      FIRST_RIGHTS,
    );
  });

  it("counts a right only with what it needs, and says what that is", () => {
    const reads = withRight(all, "chats", false);
    for (const right of RIGHTS) expect(has(reads, right.id), right.id).toBe(false);
    expect(missing(reads, "full_access")?.id).toBe("chats");
    expect(rightLine(reads, "ship")).toBe("Needs Work with your chats.");
    expect(rightLine(reads, "chats")).toBe("Off: it reads your chats and changes nothing.");

    const narrow = withRight(all, "full", false);
    expect(has(narrow, "full_access")).toBe(false);
    expect(rightLine(narrow, "full_access")).toBe("Needs Full control.");
    expect(has(narrow, "ship")).toBe(true);

    const careful = withRight(all, "ship", false);
    expect(has(careful, "ship_unasked")).toBe(false);
    expect(rightLine(careful, "ship_unasked")).toBe("Needs Commit and open pull requests.");
  });

  it("sends only what counts, and keeps the rest of the choice for when it counts again", () => {
    const reads = withRight(all, "chats", false);
    expect(coherent(reads)).toEqual({
      ...USUAL_RIGHTS,
      read_only: true,
      projects: ["project-web"],
      day_limit: 5,
    });
    expect(coherent(withRight(reads, "chats", true))).toEqual(all);
    expect(coherent(USUAL_RIGHTS)).toEqual(USUAL_RIGHTS);
  });

  it("names the projects a link sees", () => {
    const projects = [
      { id: "a", name: "web" },
      { id: "b", name: "api" },
      { id: "c", name: "docs" },
    ];
    expect(projectsLabel(null, projects)).toBe("All");
    expect(projectsLabel(["a"], projects)).toBe("web");
    expect(projectsLabel(["a", "c"], projects)).toBe("2 of 3");
    expect(projectsLabel([], projects)).toBe("None");
    // One that is gone is not counted.
    expect(projectsLabel(["gone"], projects)).toBe("None");
  });
});
