import type { AgentBrandId } from "@ghost/ui";

/** Each print is a single contour swept through a rotation.
 * Reuse the preceding group at each step so 64 strokes cost six SVG references. */
const PRINTS = {
  "claude-code": {
    line: "M187 -18 C166 -82 62 58 -17 -63 C-108 -163 -155 -29 -193 18 C-133 92 -49 138 -2 34 C49 -49 93 101 187 -18Z",
    turn: 2.8,
    tilt: -16,
    height: 0.65,
    colors: ["#e4491e", "#ff7941", "#ffb76a"],
  },
  codex: {
    line: "M-198 -5 C-114 -115 -76 -128 -4 -42 C47 22 115 73 186 -54 C170 35 78 149 -16 80 C-67 44 -112 -19 -198 -5Z",
    turn: 1.32,
    tilt: -35,
    height: 0.72,
    colors: ["#193bd3", "#246dff", "#54ccff"],
  },
  cursor: {
    line: "M-168 -30 L-68 -115 L108 -74 L171 -18 L78 76 L-148 66 Z",
    turn: 0.8,
    tilt: -26,
    height: 0.85,
    colors: ["#0b0b10", "#3b485f", "#969fab"],
  },
  grok: {
    line: "M-167 0 A167 86 0 1 0 167 0 A167 86 0 1 0 -167 0Z",
    turn: 2.05,
    tilt: -70,
    height: 0.65,
    colors: ["#111926", "#437089", "#80cfff"],
  },
  antigravity: {
    line: "M-188 48 C-12 40 -146 -101 4 -98 C126 -96 34 64 194 42 C32 98 65 -20 3 -4 C-31 0 3 90 -188 48Z",
    turn: 0.96,
    tilt: -26,
    height: 0.85,
    colors: ["#205fe9", "#8f52fc", "#ff602d"],
  },
  opencode: {
    line: "M-149 -80 H119 Q164 -80 164 -22 V12 Q164 72 104 72 H-110 Q-170 72 -170 12 V-48 Q-170 -80 -149 -80Z",
    turn: 1.25,
    tilt: -38,
    height: 0.72,
    colors: ["#075a53", "#009987", "#78d6a1"],
  },
  pi: {
    line: "M-176 53 C-96 105 -25 -109 24 -53 C156 86 134 -64 186 -58 C113 -182 87 79 30 34 C-67 -45 -99 -134 -176 53Z",
    turn: 0.9,
    tilt: -32,
    height: 0.78,
    colors: ["#3420d8", "#9862fb", "#e192fd"],
  },
  "oh-my-pi": {
    line: "M-172 -28 C-126 -36 -91 -107 -12 -83 C47 -72 94 -119 170 5 Q137 73 58 60 C-17 42 -65 180 -172 -28Z",
    turn: 1.54,
    tilt: -29,
    height: 0.71,
    colors: ["#bb226e", "#ed4b6c", "#ff964c"],
  },
  hermes: {
    line: "M-181 -4 C-149 -72 -42 -116 40 -54 C125 9 174 -61 194 -24 C186 45 63 112 -16 55 C-90 3 -134 42 -181 -4Z",
    turn: 1.56,
    tilt: -38,
    height: 0.76,
    colors: ["#262baa", "#6955ff", "#50adff"],
  },
};

const STEPS = [1, 2, 4, 8, 16, 32];

export function PassArt({ agent }: { agent: Exclude<AgentBrandId, "generic"> }) {
  const { line, turn, tilt, height, colors } = PRINTS[agent];
  const id = `print-${agent}`;
  return (
    <svg className="pass-art" viewBox="0 0 300 250" aria-hidden="true" focusable="false">
      <defs>
        <linearGradient id={id} x1="0" y1="0" x2="1" y2=".65">
          <stop stopColor={colors[0]} />
          <stop offset=".54" stopColor={colors[1]} />
          <stop offset="1" stopColor={colors[2]} />
        </linearGradient>
        <path d={line} id={`${id}-1`} />
        {STEPS.map((n) => (
          <g id={`${id}-${n * 2}`} key={n}>
            <use href={`#${id}-${n}`} />
            <use href={`#${id}-${n}`} transform={`rotate(${n * turn})`} />
          </g>
        ))}
      </defs>
      <use
        href={`#${id}-64`}
        transform={`translate(150 125) scale(1 ${height}) rotate(${tilt})`}
        fill="none"
        stroke={`url(#${id})`}
        strokeWidth="1.55"
      />
    </svg>
  );
}
