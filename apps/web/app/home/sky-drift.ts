import { frameClock } from "@ghost/ui/graphite";

const VERTEX = `
attribute vec2 corner;
varying vec2 at;
uniform vec2 cover;
void main() {
  vec2 across = corner * 0.5 + 0.5;
  at = vec2(0.5 + (across.x - 0.5) * cover.x, (1.0 - across.y) * cover.y);
  gl_Position = vec4(corner, 0.0, 1.0);
}`;

/**
 * The painting is carried along a slow, curling wind. Each point is taken from a little upwind, by
 * more and more until it starts over; two such takes, half a turn apart, cover for one another, so
 * the paint goes on moving and never arrives anywhere. What is lower down is nearer, and faster.
 */
const FRAGMENT = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif
varying vec2 at;
uniform sampler2D still;
uniform float turn;
vec2 wind(vec2 p) {
  float swell = sin(p.y * 11.0 + sin(p.x * 6.0 + 0.6) * 1.4);
  float curl = cos(p.x * 9.0 + sin(p.y * 7.0 + 1.7) * 1.2);
  float near = mix(0.55, 1.35, smoothstep(0.3, 1.0, p.y));
  return vec2(0.026 + 0.009 * swell, 0.007 * curl) * near;
}
void main() {
  vec2 blown = wind(at);
  float one = fract(turn);
  float two = fract(turn + 0.5);
  vec3 first = texture2D(still, at - blown * (one - 0.5)).rgb;
  vec3 second = texture2D(still, at - blown * (two - 0.5)).rgb;
  float share = abs(one * 2.0 - 1.0);
  gl_FragColor = vec4(mix(first, second, share * share * (3.0 - 2.0 * share)), 1.0);
}`;

/** How long the paint takes to go as far as it goes, in ms. */
const TURN = 17000;
/** Thirty drawings a second are plenty for something this slow. */
const EASY = 1000 / 31;

/**
 * Drifts a painted sky: a canvas over the still picture, which it fades in over. One draw call of
 * two looks at one picture, and none at all while it is off screen or the tab is hidden. Where the
 * processor would have to paint it, the still picture is what there is.
 */
export function drift(box: HTMLElement, still: HTMLImageElement): (() => void) | undefined {
  const canvas = document.createElement("canvas");
  const gl = canvas.getContext("webgl", {
    alpha: false,
    antialias: false,
    depth: false,
    powerPreference: "low-power",
    failIfMajorPerformanceCaveat: true,
  });
  if (!gl) return undefined;
  const program = gl.createProgram();
  for (const [kind, source] of [
    [gl.VERTEX_SHADER, VERTEX],
    [gl.FRAGMENT_SHADER, FRAGMENT],
  ] as const) {
    const shader = gl.createShader(kind);
    if (!shader) return undefined;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return undefined;
  // biome-ignore lint/correctness/useHookAtTopLevel: WebGL's own useProgram, not a hook.
  gl.useProgram(program);
  gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer());
  gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
  const corner = gl.getAttribLocation(program, "corner");
  gl.enableVertexAttribArray(corner);
  gl.vertexAttribPointer(corner, 2, gl.FLOAT, false, 0, 0);
  gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
  gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB, gl.RGB, gl.UNSIGNED_BYTE, still);
  for (const [name, value] of [
    [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE],
    [gl.TEXTURE_MIN_FILTER, gl.LINEAR],
    [gl.TEXTURE_MAG_FILTER, gl.LINEAR],
  ] as const)
    gl.texParameteri(gl.TEXTURE_2D, name, value);
  const cover = gl.getUniformLocation(program, "cover");
  const turn = gl.getUniformLocation(program, "turn");

  let last = 0;
  let leave: (() => void) | undefined;
  const draw = (time: number) => {
    if (time - last < EASY) return;
    last = time;
    gl.uniform1f(turn, (time / TURN) % 1);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };
  const size = () => {
    const { clientWidth: wide, clientHeight: tall } = box;
    if (!wide || !tall) return;
    canvas.width = wide;
    canvas.height = tall;
    gl.viewport(0, 0, wide, tall);
    // As the still picture lies: it covers the box, and is held by the middle of its top edge.
    const picture = still.naturalWidth / still.naturalHeight;
    const share = wide / tall / picture;
    gl.uniform2f(cover, Math.min(1, share), Math.min(1, 1 / share));
    last = 0;
    draw(performance.now());
  };
  const sizes = new ResizeObserver(size);
  const seen = new IntersectionObserver((entries) => {
    const here = entries[entries.length - 1]?.isIntersecting ?? false;
    if (here === !!leave) return;
    leave?.();
    leave = here ? frameClock().subscribe(draw) : undefined;
  });
  const stop = () => {
    leave?.();
    leave = undefined;
    sizes.disconnect();
    seen.disconnect();
    canvas.remove();
  };
  canvas.addEventListener("webglcontextlost", stop, { once: true });
  box.append(canvas);
  size();
  sizes.observe(box);
  seen.observe(box);
  requestAnimationFrame(() => canvas.setAttribute("data-drifting", ""));
  return () => {
    canvas.removeEventListener("webglcontextlost", stop);
    stop();
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  };
}
