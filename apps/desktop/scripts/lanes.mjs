/**
 * Does `work` for each of a list, a few at once: half this computer's cores, eight at most. Every
 * page a check opens fetches the whole app from the dev server. CI's Macs have four cores, and of
 * twenty pages opened there at once one had not arrived after a minute.
 */
import { availableParallelism } from "node:os";

const LANES = Math.max(2, Math.min(8, availableParallelism() >> 1));

export async function fewAtOnce(list, work) {
  const queue = [...list];
  const lane = async () => {
    while (queue.length > 0) await work(queue.shift());
  };
  await Promise.all(Array.from({ length: LANES }, lane));
}
