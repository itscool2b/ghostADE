import { GROUPS, relatedFeature } from "../feature-catalog";

const features = GROUPS.flatMap((group) => group.entries.map((entry) => ({ ...entry, group })));
const radius = Math.ceil(Math.sqrt(features.length + 9));
type Position = { x: number; y: number; column: number; row: number };
const positions: Position[] = [];
// The empty three-by-three center belongs to Ghost. Sorting by angle keeps a
// category's keys together from the center to the outer edge.
for (let row = -radius; row <= radius; row++) {
  for (let column = -radius; column <= radius; column++) {
    if (Math.abs(row) <= 1 && Math.abs(column) <= 1) continue;
    positions.push({ column, row, x: (column - row) * 52, y: (column + row) * 29 });
  }
}

const distance = ({ row, column }: Position) => row * row + column * column;
positions.sort((a, b) => distance(a) - distance(b));
positions.length = features.length;
const angle = ({ x, y }: Position) => Math.atan2(y / 29, x / 52);
positions.sort((a, b) => angle(a) - angle(b) || Math.hypot(a.x, a.y) - Math.hypot(b.x, b.y));

export const KEYS = features
  .map((feature, index) => {
    const place = positions[index];
    if (!place) throw new Error("Missing feature key");
    return { ...feature, ...place };
  })
  .sort((a, b) => a.y - b.y || a.x - b.x);
export type FeatureKey = (typeof KEYS)[number];
const byId = new Map(KEYS.map((key) => [key.id, key]));
export function keyFor(id: string) {
  const key = byId.get(id);
  if (!key) throw new Error(`Missing feature key for ${id}`);
  return key;
}
const previous = new Map(KEYS.map((key) => [relatedFeature(key.id).id, key]));

export function before(key: FeatureKey) {
  return previous.get(key.id) ?? key;
}
export function after(key: FeatureKey) {
  return keyFor(relatedFeature(key.id).id);
}

/** Arrow keys follow the projection, skipping over the center key. */
export function neighbor(from: FeatureKey, direction: string) {
  const horizontal = direction === "ArrowLeft" || direction === "ArrowRight";
  const sign = direction === "ArrowLeft" || direction === "ArrowUp" ? -1 : 1;
  let best = from;
  let distance = Infinity;
  for (const key of KEYS) {
    const dx = (key.x - from.x) / 52;
    const dy = (key.y - from.y) / 29;
    const forward = (horizontal ? dx : dy) * sign;
    if (forward <= 0) continue;
    const cost = forward + Math.abs(horizontal ? dy : dx) * 3;
    if (cost < distance) {
      best = key;
      distance = cost;
    }
  }
  return best;
}
