/**
 * The still of Rooftop (home/RooftopDemo.tsx): a moment of the run the page plays by itself, painted
 * by the game itself in its own pixels. It is what stands there before the game has loaded, without
 * scripts and under reduced motion.
 *
 * Usage: node apps/web/scripts/rooftop.mjs [--at step]
 */
import { writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { crc32, deflateSync } from "node:zlib";
import { advance, leap, newRun, paintRun, skyline, TALL } from "../app/home/rooftop-game.ts";
import { SHOWN } from "../app/home/rooftop-run.ts";

const { values } = parseArgs({ options: { at: { type: "string", default: "392" } } });
const WIDE = 240;

const run = newRun();
while (run.at < Number(values.at) && !run.end) {
  if (SHOWN.includes(run.at)) leap(run);
  advance(run);
}

const colors = [];
const pixels = new Uint8Array(WIDE * TALL);
const paint = (x, y, w, h, color) => {
  let index = colors.indexOf(color);
  if (index < 0) index = colors.push(color) - 1;
  for (let row = Math.max(0, y); row < Math.min(TALL, y + h); row++)
    for (let col = Math.max(0, x); col < Math.min(WIDE, x + w); col++)
      pixels[row * WIDE + col] = index;
};
skyline(paint, WIDE, TALL);
paintRun(paint, run, WIDE);

const chunk = (name, data) => {
  const body = Buffer.concat([Buffer.from(name, "latin1"), data]);
  const all = Buffer.alloc(body.length + 8);
  all.writeUInt32BE(data.length, 0);
  body.copy(all, 4);
  all.writeUInt32BE(crc32(body), body.length + 4);
  return all;
};
const header = Buffer.alloc(13);
header.writeUInt32BE(WIDE, 0);
header.writeUInt32BE(TALL, 4);
header.set([8, 3, 0, 0, 0], 8);
const rows = Buffer.concat(
  Array.from({ length: TALL }, (_, row) =>
    Buffer.concat([Buffer.from([0]), pixels.subarray(row * WIDE, (row + 1) * WIDE)]),
  ),
);
const file = resolve(dirname(fileURLToPath(import.meta.url)), "../public/art/rooftop.png");
writeFileSync(
  file,
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk("IHDR", header),
    chunk("PLTE", Buffer.from(colors.map((color) => color.slice(1)).join(""), "hex")),
    chunk("IDAT", deflateSync(rows, { level: 9 })),
    chunk("IEND", Buffer.alloc(0)),
  ]),
);
process.stdout.write(`${file}: ${WIDE} by ${TALL}, ${colors.length} colors\n`);
