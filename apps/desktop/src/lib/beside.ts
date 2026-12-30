/** Only chat ids and the divider position are saved, separately for each local profile. */
export interface Beside {
  left: string | null;
  right: string | null;
  focus: "left" | "right";
  share: number;
}
const key = (profile: string) => "ghost.beside." + profile;
const initial: Beside = { left: null, right: null, focus: "left", share: 0.5 };

export function parseBeside(value: string | null): Beside {
  try {
    const saved = JSON.parse(value ?? "null") as Partial<Beside> | null;
    if (!saved) return initial;
    const { left, right, focus, share } = saved;
    const pair =
      typeof left === "string" &&
      typeof right === "string" &&
      left !== right &&
      left.length > 0 &&
      right.length > 0 &&
      left.length <= 256 &&
      right.length <= 256;
    return {
      left: pair ? left : null,
      right: pair ? right : null,
      focus: focus === "right" ? "right" : "left",
      share: typeof share === "number" && share > 0 && share < 1 ? share : 0.5,
    };
  } catch {
    return initial;
  }
}
export function readBeside(profile: string): Beside {
  try {
    return parseBeside(localStorage.getItem(key(profile)));
  } catch {
    return initial;
  }
}
export function saveBeside(profile: string, value: Beside) {
  try {
    localStorage.setItem(key(profile), JSON.stringify(value));
  } catch {
    /* Storage can be unavailable. */
  }
}
