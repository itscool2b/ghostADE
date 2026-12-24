/**
 * Paints the website's two skies and the cloud that stands in front of the window (public/art), as
 * a painter would: a ground of light blue, banks of cloud built from hundreds of puffs with one
 * light over them, then the whole thing painted again in four layers of brush strokes, wide to
 * fine, each stroke following the shapes under it. No photograph and no picture made elsewhere.
 *
 * - sky: the opening. A bright cloud behind the headline, clear blue behind the window, and banks
 *   at both sides that go down into the white page.
 * - close: the end of the page, from under the page's white into the blue, and down onto a cloud,
 *   with one white cloud in the middle of it for the ghost, whose blue is the sky's own.
 * - cloud: the bank in front of the window's foot, on nothing, so the window stands in it.
 *
 * Home's Sky.tsx shows the pictures and drifts them. The same seed paints the same sky.
 *
 * Usage: node apps/web/scripts/sky.mjs [--only name] [--png folder]
 */
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";

const { values } = parseArgs({
  options: { only: { type: "string", multiple: true }, png: { type: "string" } },
});
const out = resolve(dirname(fileURLToPath(import.meta.url)), "../public/art");

/** The brushes, wide to fine. A fine one only goes where there is something to say (`only`). */
const BRUSHES = [
  { size: 90, step: 42, long: 3.4, blur: 16, bristles: 15, alpha: 0.5, jitter: 6 },
  { size: 46, step: 23, long: 3.6, blur: 7, bristles: 11, alpha: 0.46, jitter: 6 },
  { size: 21, step: 12, long: 3.2, blur: 2.8, bristles: 6, alpha: 0.55, jitter: 5, only: 2.4 },
  { size: 9, step: 7, long: 3, blur: 1.1, bristles: 3, alpha: 0.6, jitter: 4, only: 7 },
];

const PICTURES = {
  sky: {
    width: 2400,
    height: 1560,
    small: 1200,
    seed: 23,
    fade: 0.15,
    wisps: 34,
    wispy: [0.3, 0.72],
    ground: [
      [0, "#c6e2ff"],
      [0.3, "#add6ff"],
      [0.56, "#8ec5fe"],
      [0.8, "#9ccdff"],
      [1, "#dcedff"],
    ],
    banks: [
      {
        x: 0.5,
        y: 0.43,
        wide: 1.26,
        tall: 0.52,
        puffs: 470,
        shade: 0.24,
        folds: 14,
        floor: 0.66,
        flat: 0.05,
        shape: [
          { at: 0.02, up: 1, wide: 0.5 },
          { at: -0.66, up: 1, wide: 0.34 },
          { at: 0.6, up: 0.78, wide: 0.24 },
        ],
      },
      { x: 0.5, y: 0.86, wide: 1.1, tall: 0.1, puffs: 260, far: 0.42, even: true, towers: 11 },
      {
        x: 0.05,
        y: 1,
        wide: 0.62,
        tall: 0.42,
        puffs: 300,
        shape: [
          { at: -0.18, up: 1, wide: 0.2 },
          { at: 0.24, up: 0.62, wide: 0.24 },
          { at: 0.7, up: 0.34, wide: 0.2 },
        ],
      },
      {
        x: 0.96,
        y: 1,
        wide: 0.66,
        tall: 0.52,
        puffs: 330,
        shape: [
          { at: 0.06, up: 1, wide: 0.2 },
          { at: -0.34, up: 0.56, wide: 0.22 },
          { at: -0.74, up: 0.3, wide: 0.2 },
        ],
      },
      { x: 0.5, y: 1.05, wide: 1.4, tall: 0.18, puffs: 300, even: true, towers: 9, shade: 0.3 },
    ],
  },
  close: {
    width: 2400,
    height: 1500,
    small: 1200,
    seed: 41,
    fade: 0.1,
    wisps: 40,
    wispy: [0.3, 0.8],
    ground: [
      [0, "#ffffff"],
      [0.16, "#e9f4ff"],
      [0.42, "#b2d8ff"],
      [0.72, "#8cc4fd"],
      [1, "#a9d4ff"],
    ],
    banks: [
      {
        x: 0.5,
        y: 0.24,
        wide: 1.4,
        tall: 0.34,
        puffs: 420,
        even: true,
        towers: 12,
        floor: 0.9,
        flat: 0.12,
        shade: 0.2,
        folds: 12,
      },
      { x: 0.5, y: 0.88, wide: 1.1, tall: 0.12, puffs: 280, far: 0.4, even: true, towers: 11 },
      {
        x: 0.02,
        y: 1.02,
        wide: 0.7,
        tall: 0.4,
        puffs: 300,
        shape: [
          { at: 0.1, up: 1, wide: 0.24 },
          { at: 0.56, up: 0.5, wide: 0.24 },
        ],
      },
      {
        x: 0.98,
        y: 1.02,
        wide: 0.7,
        tall: 0.34,
        puffs: 300,
        shape: [
          { at: -0.12, up: 1, wide: 0.22 },
          { at: -0.6, up: 0.56, wide: 0.24 },
        ],
      },
      { x: 0.5, y: 1.06, wide: 1.5, tall: 0.2, puffs: 320, even: true, towers: 10, shade: 0.3 },
      {
        x: 0.5,
        y: 0.455,
        wide: 0.4,
        tall: 0.24,
        puffs: 340,
        floor: 0.34,
        flat: 0.1,
        shade: 0.22,
        folds: 16,
        shape: [
          { at: 0.04, up: 1, wide: 0.42 },
          { at: -0.52, up: 0.5, wide: 0.26 },
          { at: 0.58, up: 0.42, wide: 0.22 },
        ],
      },
    ],
  },
  cloud: {
    width: 2400,
    height: 460,
    small: 1200,
    seed: 12,
    fade: 0.46,
    wisps: 0,
    clear: true,
    banks: [
      {
        x: 0.07,
        y: 0.98,
        wide: 0.46,
        tall: 0.8,
        puffs: 420,
        size: [0.06, 0.17],
        shade: 0.34,
        shape: [
          { at: -0.1, up: 0.94, wide: 0.3 },
          { at: 0.5, up: 0.5, wide: 0.26 },
        ],
      },
      {
        x: 0.95,
        y: 0.98,
        wide: 0.46,
        tall: 0.86,
        puffs: 460,
        size: [0.06, 0.17],
        shade: 0.34,
        shape: [
          { at: 0.1, up: 0.92, wide: 0.28 },
          { at: -0.46, up: 0.56, wide: 0.26 },
        ],
      },
      {
        x: 0.5,
        y: 1.06,
        wide: 1.3,
        tall: 0.62,
        puffs: 1500,
        size: [0.05, 0.15],
        even: true,
        towers: 14,
        floor: 0.62,
        shade: 0.26,
      },
    ],
  },
};

/** Runs in the page, so it stands on its own. Answers with the picture as PNG and as WebP. */
async function paint(options) {
  const { width: W, height: H, seed, banks, ground, wisps, brushes, fade, clear, small } = options;
  let state = seed >>> 0;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const between = (a, b) => a + (b - a) * random();
  const middling = () => (random() + random() + random() + random() - 2) / 1.1;
  const clamp = (value, low, high) => Math.max(low, Math.min(high, value));
  // The shapes are worked out at half the picture's size; the brush works at all of it.
  const scale = 0.5;
  const w = Math.round(W * scale);
  const h = Math.round(H * scale);
  const surface = () => {
    const canvas = new OffscreenCanvas(w, h);
    return [canvas, canvas.getContext("2d", { willReadFrequently: true })];
  };

  const field = new Float32Array(256 * 256);
  for (let i = 0; i < field.length; i++) field[i] = random() * 2 - 1;
  const noise = (x, y) => {
    const [left, top] = [Math.floor(x), Math.floor(y)];
    const [fx, fy] = [x - left, y - top];
    const u = fx * fx * (3 - 2 * fx);
    const v = fy * fy * (3 - 2 * fy);
    const at = (dx, dy) => field[((top + dy) & 255) * 256 + ((left + dx) & 255)];
    return (at(0, 0) * (1 - u) + at(1, 0) * u) * (1 - v) + (at(0, 1) * (1 - u) + at(1, 1) * u) * v;
  };
  const clouded = (x, y) => {
    let [sum, share, px, py] = [0, 0.5, x, y];
    for (let i = 0; i < 4; i++) {
      sum += share * noise(px, py);
      px = px * 2.03 + 17;
      py = py * 2.03 + 31;
      share *= 0.5;
    }
    return sum;
  };
  /** Pushes a layer's pixels about, so nothing in it stays round. */
  const pushed = (layer, amount, size) => {
    const from = layer.getContext("2d").getImageData(0, 0, w, h).data;
    const [next, ink] = surface();
    const image = ink.createImageData(w, h);
    const to = image.data;
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const sx = x + amount * 2 * clouded(x / size, y / size);
        const sy = y + amount * 2 * clouded(x / size + 91, y / size + 47);
        const x0 = clamp(Math.floor(sx), 0, w - 2);
        const y0 = clamp(Math.floor(sy), 0, h - 2);
        const fx = clamp(sx - x0, 0, 1);
        const fy = clamp(sy - y0, 0, 1);
        const near = (y0 * w + x0) * 4;
        const places = [near, near + 4, near + w * 4, near + w * 4 + 4];
        const shares = [(1 - fx) * (1 - fy), fx * (1 - fy), (1 - fx) * fy, fx * fy];
        let [r, g, b, a] = [0, 0, 0, 0];
        for (let i = 0; i < 4; i++) {
          const held = shares[i] * from[places[i] + 3];
          r += held * from[places[i]];
          g += held * from[places[i] + 1];
          b += held * from[places[i] + 2];
          a += held;
        }
        if (a < 0.5) continue;
        const at = (y * w + x) * 4;
        to[at] = r / a;
        to[at + 1] = g / a;
        to[at + 2] = b / a;
        to[at + 3] = a;
      }
    ink.putImageData(image, 0, 0);
    return next;
  };

  // ------------------------------------------------------------------------- what is painted
  const [scene, on] = surface();
  if (!clear) {
    const wash = on.createLinearGradient(0, 0, 0, h);
    for (const [at, colour] of ground) wash.addColorStop(at, colour);
    on.fillStyle = wash;
    on.fillRect(0, 0, w, h);
  }
  // Long thin cloud, high up.
  for (let i = 0; i < wisps; i++) {
    const x = between(-0.1, 1.1) * w;
    const y = between(...options.wispy) * h;
    const long = between(0.08, 0.34) * w;
    const strand = on.createLinearGradient(-long / 2, 0, long / 2, 0);
    strand.addColorStop(0, "rgb(255 255 255 / 0)");
    strand.addColorStop(0.5, `rgb(255 255 255 / ${between(0.05, 0.3)})`);
    strand.addColorStop(1, "rgb(255 255 255 / 0)");
    on.save();
    on.translate(x, y);
    on.rotate(between(-0.16, 0.05));
    on.fillStyle = strand;
    on.beginPath();
    on.ellipse(0, 0, long / 2, between(1, 7), 0, 0, Math.PI * 2);
    on.fill();
    on.restore();
  }
  const air = [186, 217, 249];
  /** The light comes from the upper right. */
  const sun = [0.42, -0.62];
  for (const bank of banks) {
    const { x, y, wide, tall, puffs, far = 0, even = false, floor = 0.24, flat } = bank;
    const [cx, cy, half, high] = [x * w, y * h, (wide * w) / 2, tall * h];
    const seen = (colour) =>
      colour.map((value, i) => Math.round(value + (air[i] - value) * far)).join(" ");
    const [layer, ink] = surface();
    const puff = (px, py, r, [lit, turned, away], alpha) => {
      const ball = ink.createRadialGradient(
        px + sun[0] * r * 0.5,
        py + sun[1] * r * 0.5,
        r * 0.05,
        px,
        py,
        r,
      );
      ball.addColorStop(0, `rgb(${lit} / ${alpha})`);
      ball.addColorStop(0.5, `rgb(${lit} / ${alpha})`);
      ball.addColorStop(0.78, `rgb(${turned} / ${alpha})`);
      ball.addColorStop(0.93, `rgb(${away} / ${alpha * 0.86})`);
      ball.addColorStop(1, `rgb(${away} / 0)`);
      ink.fillStyle = ball;
      ink.beginPath();
      ink.arc(px, py, r, 0, Math.PI * 2);
      ink.fill();
    };
    const tones = [
      [seen([255, 255, 255]), seen([246, 250, 255]), seen([222, 236, 252])],
      [seen([255, 254, 251]), seen([238, 246, 255]), seen([206, 226, 249])],
      [seen([249, 252, 255]), seen([224, 238, 253]), seen([188, 214, 245])],
    ];
    const towers =
      bank.shape ??
      Array.from({ length: bank.towers }, () => ({
        at: between(-0.9, 0.9),
        up: between(0.45, 1),
        wide: between(0.1, 0.24),
      }));
    const built = [];
    for (let i = 0; i < puffs; i++) {
      const across = clamp(even ? between(-1.05, 1.05) : middling() * 0.78, -1.05, 1.05);
      const round = even ? 1 : Math.sqrt(Math.max(0, 1 - Math.min(1, across * across)));
      let top = floor * round;
      for (const tower of towers)
        top = Math.max(top, tower.up * Math.exp(-(((across - tower.at) / tower.wide) ** 2)));
      const up = random() ** 0.7 * top;
      const r = high * between(...(bank.size ?? [0.09, 0.26])) * (1.1 - 0.62 * up);
      built.push({ px: cx + across * half, py: cy - up * high, r, up, edge: up / (top || 1) });
    }
    // From the far shoulder down to the near foot.
    built.sort((one, two) => two.up - one.up + (random() - 0.5) * 0.34);
    for (const { px, py, r, edge } of built) {
      const pick = random();
      const lower = edge > 0.4 ? (pick < 0.55 ? 0 : 1) : pick < 0.35 ? 1 : pick < 0.5 ? 0 : 2;
      puff(px, py, r, tones[edge > 0.72 ? 0 : lower], between(0.8, 1));
      for (let k = edge > 0.6 ? 6 : 2; k > 0; k--) {
        const turn = between(-2.6, 0.5);
        const crumb = r * between(0.12, 0.44);
        puff(
          px + Math.cos(turn) * r * 0.9,
          py + Math.sin(turn) * r * 0.9,
          crumb,
          tones[random() < 0.8 ? 0 : 1],
          between(0.7, 1),
        );
      }
    }
    // A cloud that hangs in the air has a flat foot.
    if (flat !== undefined) {
      ink.globalCompositeOperation = "destination-out";
      const cut = ink.createLinearGradient(0, cy - high * flat, 0, cy + high * 0.04);
      cut.addColorStop(0, "rgb(0 0 0 / 0)");
      cut.addColorStop(1, "rgb(0 0 0 / 1)");
      ink.fillStyle = cut;
      ink.fillRect(0, cy - high * flat, w, h);
    }
    // One light over the whole bank: its sunny shoulder white, its underside in the air's blue.
    ink.globalCompositeOperation = "source-atop";
    const under = seen([150, 192, 240]);
    const light = ink.createLinearGradient(
      cx + half * 0.35,
      cy - high,
      cx - half * 0.2,
      cy + high * 0.12,
    );
    light.addColorStop(0, "rgb(255 255 255 / 0.3)");
    light.addColorStop(0.3, `rgb(${under} / 0)`);
    light.addColorStop(1, `rgb(${under} / ${bank.shade ?? 0.5})`);
    ink.fillStyle = light;
    ink.fillRect(0, 0, w, h);
    // Its folds, in light and shade.
    const image = ink.getImageData(0, 0, w, h);
    const pixels = image.data;
    for (let py = 0; py < h; py++)
      for (let px = 0; px < w; px++) {
        const at = (py * w + px) * 4;
        if (!pixels[at + 3]) continue;
        const fold = clouded(px / (high * 0.34) + 9, py / (high * 0.22) + 3) * (bank.folds ?? 26);
        pixels[at] += fold * 1.25;
        pixels[at + 1] += fold * 0.8;
        pixels[at + 2] += fold * 0.35;
      }
    ink.putImageData(image, 0, 0);
    on.filter = "blur(0.7px)";
    on.drawImage(pushed(pushed(layer, high * 0.05, high * 0.2), high * 0.02, high * 0.05), 0, 0);
    on.filter = "none";
  }
  // Down into the page's white.
  const foot = on.createLinearGradient(0, h * (1 - fade), 0, h);
  for (const [at, share] of [
    [0, 0],
    [0.45, 0.45],
    [0.75, 0.9],
    [0.92, 1],
    [1, 1],
  ])
    foot.addColorStop(at, `rgb(255 255 255 / ${share})`);
  on.fillStyle = foot;
  on.fillRect(0, 0, w, h);
  on.globalCompositeOperation = "source-over";

  // ------------------------------------------------------------------------------- the brush
  const picture = new OffscreenCanvas(W, H);
  const brush = picture.getContext("2d");
  brush.lineCap = "round";
  brush.lineJoin = "round";
  brush.drawImage(scene, 0, 0, W, H);
  const seenThrough = (radius) => {
    const [, look] = surface();
    look.filter = `blur(${radius}px)`;
    look.drawImage(scene, 0, 0);
    return look.getImageData(0, 0, w, h).data;
  };
  const solid = on.getImageData(0, 0, w, h).data;
  const place = (x, y) => (clamp(y | 0, 0, h - 1) * w + clamp(x | 0, 0, w - 1)) * 4;
  const drift = (x, y) =>
    0.32 * Math.sin(x * 2.1 + y * 1.3 + 1.7) + 0.22 * Math.sin(x * 4.7 - y * 3.1) - 0.05;
  for (const { size, step, long, blur, bristles, alpha, jitter, only = 0 } of brushes) {
    const seenAs = seenThrough(blur);
    const lightness = (x, y) => {
      const at = place(x, y);
      return seenAs[at] * 0.45 + seenAs[at + 1] * 0.45 + seenAs[at + 2] * 0.1;
    };
    const places = [];
    for (let y = 0; y < H; y += step)
      for (let x = 0; x < W; x += step)
        places.push([x + between(-0.6, 0.6) * step, y + between(-0.6, 0.6) * step]);
    for (let i = places.length - 1; i > 0; i--) {
      const j = Math.floor(random() * (i + 1));
      [places[i], places[j]] = [places[j], places[i]];
    }
    for (const [x, y] of places) {
      const [sx, sy] = [x * scale, y * scale];
      const at = place(sx, sy);
      if (clear && solid[at + 3] < 200) continue;
      const reach = Math.max(2, size * scale * 0.6);
      const gx = lightness(sx + reach, sy) - lightness(sx - reach, sy);
      const gy = lightness(sx, sy + reach) - lightness(sx, sy - reach);
      const edge = Math.hypot(gx, gy);
      if (only && edge < only) continue;
      let turn = Math.atan2(gx, -gy);
      if (turn > Math.PI / 2) turn -= Math.PI;
      if (turn < -Math.PI / 2) turn += Math.PI;
      const trust = Math.min(1, edge / 14);
      const calm = drift((x / W) * 3, (y / H) * 3);
      const angle = calm * (1 - trust) + turn * trust + between(-0.16, 0.16);
      const tone = between(-jitter, jitter);
      const warm = between(-jitter, jitter) * 0.35;
      const length = size * long * between(0.6, 1.25) * (1 - 0.45 * trust);
      const [dx, dy] = [Math.cos(angle), Math.sin(angle)];
      const bend = between(-0.16, 0.16) * length;
      for (let k = 0; k < bristles; k++) {
        const off = ((k + 0.5) / bristles - 0.5) * size;
        const hair = between(-1, 1) * jitter * 0.7;
        const r = seenAs[at] + tone + warm + hair;
        const g = seenAs[at + 1] + tone + hair;
        const b = seenAs[at + 2] + tone * 0.55 - warm + hair;
        brush.strokeStyle = `rgb(${r | 0} ${g | 0} ${b | 0} / ${alpha * between(0.55, 1)})`;
        brush.lineWidth = (size / bristles) * between(1.1, 2);
        const start = -length / 2 + between(0, 0.22) * length;
        const end = length / 2 - between(0, 0.22) * length;
        const [px, py] = [x - dy * off, y + dx * off];
        brush.beginPath();
        brush.moveTo(px + dx * start, py + dy * start);
        brush.quadraticCurveTo(px - dy * bend, py + dx * bend, px + dx * end, py + dy * end);
        brush.stroke();
      }
    }
    // On nothing, the wide brushes keep inside the cloud and only the fine ones break its edge.
    if (clear && size > 30) {
      brush.globalCompositeOperation = "destination-in";
      brush.drawImage(scene, 0, 0, W, H);
      brush.globalCompositeOperation = "source-over";
    }
  }
  const half = new OffscreenCanvas(small, Math.round((small * H) / W));
  const shrink = half.getContext("2d");
  shrink.imageSmoothingQuality = "high";
  shrink.drawImage(picture, 0, 0, half.width, half.height);
  const text = async (canvas, type, quality) => {
    const bytes = new Uint8Array(
      await (await canvas.convertToBlob({ type, quality })).arrayBuffer(),
    );
    let binary = "";
    for (let i = 0; i < bytes.length; i += 8192)
      binary += String.fromCharCode(...bytes.subarray(i, i + 8192));
    return btoa(binary);
  };
  return {
    png: await text(picture, "image/png"),
    large: await text(picture, "image/webp", 0.86),
    small: await text(half, "image/webp", 0.86),
  };
}

const browser = await chromium.launch();
try {
  await mkdir(out, { recursive: true });
  if (values.png) await mkdir(resolve(values.png), { recursive: true });
  await Promise.all(
    Object.entries(PICTURES)
      .filter(([name]) => !values.only || values.only.includes(name))
      .map(async ([name, picture]) => {
        const page = await browser.newPage();
        const made = await page.evaluate(paint, { ...picture, brushes: BRUSHES });
        const save = (file, data) => writeFile(file, Buffer.from(data, "base64"));
        await save(resolve(out, `${name}.webp`), made.large);
        await save(resolve(out, `${name}-small.webp`), made.small);
        if (values.png) await save(resolve(values.png, `${name}.png`), made.png);
        const size = (data) => `${Math.round((data.length * 3) / 4 / 1024)} KB`;
        console.log(`${name}: ${size(made.large)}, small ${size(made.small)}`);
      }),
  );
} finally {
  await browser.close();
}
