import { AGENTS } from "./agents";
import { INTRO } from "./intro";
import type { Scene } from "./kit";
import { ORGANIZE } from "./organize";
import { TOOLS } from "./tools";

export { type Scene, ScenePlayer } from "./kit";
export { INVITATION } from "./organize";

/** A scene for every stop of the tour, by the stop's id. A test holds that none is without one. */
export const SCENES: Readonly<Record<string, Scene>> = {
  ...INTRO,
  ...AGENTS,
  ...TOOLS,
  ...ORGANIZE,
};
