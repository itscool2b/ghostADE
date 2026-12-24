import { LOGO_SMALL_PATH } from "@ghost/ui/graphite";
import type { CSSProperties, ReactNode } from "react";

/**
 * The library's drawings (home/Library.tsx): twelve small stages in one hand. Each is flat shapes in
 * the page's own few colours, on 240 by 136 units, with its thing in the middle and about as heavy
 * as the next one's: ink is what is there, blue is what is going on, white is the app's own paper.
 * They stand finished; a hand on an entry plays its drawing once (window.css).
 */

const nth = (index: number) => ({ "--n": index }) as CSSProperties;

/** Two branches off one line, each with what a chat did there. */
const worktrees = (
  <>
    <path className="line ink" d="M40 104H200" />
    <path className="line mark draw" pathLength={1} d="M60 104C98 104 78 32 116 32H200" />
    <path
      className="line ghost draw"
      style={nth(1)}
      pathLength={1}
      d="M106 104C134 104 122 68 150 68H200"
    />
    <circle className="is-ink" cx="60" cy="104" r="9" />
    <circle className="is-ink" cx="106" cy="104" r="9" />
    <circle className="is-mark pop" cx="140" cy="32" r="9" />
    <circle className="is-mark pop" style={nth(1)} cx="180" cy="32" r="9" />
    <circle className="is-ghost pop" style={nth(2)} cx="180" cy="68" r="9" />
  </>
);

/** Notes, held like cards: the one in front is being written. */
const memory = (
  <>
    <g className="fan" style={{ "--turn": "-14deg" } as CSSProperties}>
      <rect className="is-ghost" x="86" y="35" width="68" height="74" rx="12" />
    </g>
    <g className="fan" style={{ "--turn": "14deg" } as CSSProperties}>
      <rect className="is-mark" x="86" y="35" width="68" height="74" rx="12" />
    </g>
    <rect className="is-white" x="86" y="26" width="68" height="84" rx="12" />
    <rect className="is-ink write" x="99" y="42" width="28" height="7" rx="3.5" />
    <rect className="is-pale write" style={nth(1)} x="99" y="59" width="42" height="6" rx="3" />
    <rect className="is-pale write" style={nth(2)} x="99" y="73" width="42" height="6" rx="3" />
    <rect className="is-pale write" style={nth(3)} x="99" y="87" width="24" height="6" rx="3" />
  </>
);

/** A value that is only dots, and the lock on it. */
const secrets = (
  <>
    <rect className="is-white" x="40" y="44" width="160" height="48" rx="24" />
    {[66, 83, 100, 117, 134].map((x, index) => (
      <circle className="is-ink dot" style={nth(index)} key={x} cx={x} cy="68" r="5.5" />
    ))}
    <circle className="is-mark" cx="176" cy="68" r="18" />
    <path className="lock-loop" d="M171 66.5v-3.6a5 5 0 0 1 10 0v3.6" />
    <rect className="is-white" x="167.5" y="65.5" width="17" height="12.5" rx="3.4" />
  </>
);

/** The switch over a chat: its words, or its agent's own terminal. */
const tui = (
  <>
    <rect className="is-ink" x="48" y="36" width="144" height="64" rx="32" />
    <rect className="is-white thumb" x="54" y="42" width="66" height="52" rx="26" />
    <path
      className="side-chat"
      d="M78.5 57h17a5 5 0 0 1 5 5v9a5 5 0 0 1-5 5h-6.5l-6.5 5.5V76h-4a5 5 0 0 1-5-5v-9a5 5 0 0 1 5-5Z"
    />
    <path className="side-terminal" d="m143 59 9 9-9 9M157 78h11" />
  </>
);

/** What was sent goes, and what waits behind it moves up. All are as long, so none jumps. */
const queue = (
  <g className="line-up">
    {[18, 54, 90, 126].map((y, index) => (
      <g className="waits" key={y}>
        <rect className="is-white" x="54" y={y} width="132" height="28" rx="14" />
        <rect className="is-pale" x="70" y={y + 11} width="64" height="6" rx="3" />
        {index < 2 && (
          <g className="goes">
            <rect className="is-mark" x="54" y={y} width="132" height="28" rx="14" />
            <rect className="is-white" x="70" y={y + 11} width="64" height="6" rx="3" />
            <path className="arrow-up" d={`M168 ${y + 19}v-10m-4.5 4.5 4.5-4.5 4.5 4.5`} />
          </g>
        )}
      </g>
    ))}
  </g>
);

/** Three things running: two are through. */
const tasks = (
  <>
    <rect className="is-white" x="48" y="20" width="144" height="96" rx="16" />
    {[42, 68, 94].map((y, index) => (
      <g style={nth(index)} key={y}>
        <rect className="is-stage" x="90" y={y - 4} width="86" height="8" rx="4" />
        <rect
          className={index < 2 ? "is-ink fill" : "is-mark fill"}
          x="90"
          y={y - 4}
          width={index < 2 ? 86 : 50}
          height="8"
          rx="4"
        />
        {index < 2 ? (
          <g className="pop">
            <circle className="is-ghost" cx="70" cy={y} r="9" />
            <path className="tick" d={`m66 ${y + 0.3} 2.9 2.9 5.3-5.8`} />
          </g>
        ) : (
          <path className="spin" d={`M70 ${y - 7}a7 7 0 1 1-7 7`} />
        )}
      </g>
    ))}
  </>
);

/** A phone. The agent's finger comes to its button, and the page behind it goes on. */
const phone = (
  <>
    <rect className="is-ink" x="89" y="14" width="62" height="108" rx="15" />
    <rect className="is-white" x="94.5" y="19.5" width="51" height="97" rx="10" />
    <rect className="is-ink" x="111.5" y="23.5" width="17" height="5.5" rx="2.75" />
    <g className="rolls">
      <rect className="is-ghost" x="101" y="35" width="38" height="27" rx="6.5" />
      <rect className="is-pale" x="101" y="68" width="38" height="6" rx="3" />
      <rect className="is-pale" x="101" y="79" width="23" height="6" rx="3" />
    </g>
    <rect className="is-mark pressed" x="101" y="93" width="38" height="17" rx="8.5" />
    <circle className="touch" cx="120" cy="101.5" r="12" />
  </>
);

/** The middle of the hero in every frame of its jump but the last. */
const JUMP = [
  [67, 78],
  [84, 50],
  [102, 34],
  [120, 28],
  [138, 34],
] as const;

/** The ghost plays: one step, one frame, one look. */
const games = (
  <>
    <rect className="is-ink" x="36" y="98" width="62" height="20" rx="7" />
    <rect className="is-ink" x="142" y="98" width="62" height="20" rx="7" />
    <rect className="is-mark" x="110" y="98" width="20" height="20" rx="7" />
    {JUMP.map(([x, y], index) => (
      <circle className="is-ink frame" style={nth(index)} key={x} cx={x} cy={y} r="3.5" />
    ))}
    <g className="hero-jump">
      <path
        className="is-ghost"
        fillRule="evenodd"
        transform="translate(150 57) scale(0.042)"
        d={LOGO_SMALL_PATH}
      />
    </g>
  </>
);

const VOICE = [22, 40, 66, 48, 84, 58, 74, 36, 18];

/** A voice. */
const dictation = VOICE.map((tall, index) => (
  <rect
    className={index < 5 ? "is-mark says" : "is-ink says"}
    style={nth(index)}
    key={tall}
    x={43 + index * 18}
    y={68 - tall / 2}
    width="10"
    height={tall}
    rx="5"
  />
));

/** The words of a reply: where they start, and how long they are. */
const SAID = [
  [64, 44, 30],
  [100, 44, 46],
  [152, 44, 22],
  [64, 64, 40],
  [110, 64, 26],
  [142, 64, 32],
  [64, 84, 24],
  [94, 84, 38],
] as const;
const READ = 4;

/** A reply read out: the words that were said, the one being said, and the rest. */
const aloud = (
  <>
    <rect className="is-white" x="46" y="24" width="148" height="88" rx="16" />
    {SAID.map(([x, y, wide], index) => (
      <g key={`${x}-${y}`} style={nth(index)}>
        <rect className="is-pale" x={x} y={y} width={wide} height="8" rx="4" />
        {index <= READ && (
          <rect
            className={index < READ ? "is-ink said" : "is-mark said"}
            x={x}
            y={y}
            width={wide}
            height="8"
            rx="4"
          />
        )}
      </g>
    ))}
    <circle className="is-ink" cx="168" cy="92" r="13" />
    <path className="is-white" d="M164.5 86.5v11l9-5.5Z" />
  </>
);

/** A sketch over the page, made while talking. */
const canvas = (
  <>
    <rect className="is-white" x="46" y="20" width="148" height="96" rx="16" />
    <rect className="is-pale" x="62" y="36" width="44" height="7" rx="3.5" />
    <rect className="is-pale" x="62" y="50" width="28" height="7" rx="3.5" />
    <rect className="is-ghost" x="126" y="68" width="44" height="22" rx="11" />
    <path
      className="line mark draw"
      pathLength={1}
      d="M150 58C126 55 113 66 114 80C115 96 134 103 153 101C173 99 184 90 183 77C182 64 166 57 143 59"
    />
    <path
      className="line mark draw"
      style={nth(1)}
      pathLength={1}
      d="M72 98C70 82 80 72 100 74M91 66l10 8-9 8"
    />
  </>
);

/** The six colorways: the light and the dark of each, and its own colour. */
const WAYS = [
  ["#ffffff", "#0b0d12", "#8cc3ff"],
  ["#ffffff", "#000000", "#9a9a9a"],
  ["#f6f1e6", "#2a241a", "#d8b46a"],
  ["#ffffff", "#141a26", "#5d8bf0"],
  ["#ffffff", "#182016", "#84b965"],
  ["#ffffff", "#1f1726", "#b48cf5"],
] as const;

const colorways = WAYS.map(([light, dark, own], index) => {
  const x = 68 + (index % 3) * 52;
  const y = 42 + Math.floor(index / 3) * 52;
  return (
    <g className="turns" style={nth(index)} key={dark}>
      <circle fill={light} cx={x} cy={y} r="21" />
      <path fill={dark} d={`M${x} ${y - 21}a21 21 0 0 1 0 42Z`} />
      <circle fill={own} cx={x} cy={y} r="9" />
    </g>
  );
});

const DRAWINGS = {
  worktrees,
  memory,
  secrets,
  tui,
  queue,
  tasks,
  phone,
  games,
  dictation,
  aloud,
  canvas,
  colorways,
} satisfies Record<string, ReactNode>;

export type Drawing = keyof typeof DRAWINGS;

/** A drawing on its stage, or with a `box` of its own only what is in that. */
export function LibraryArt({ name, box = "0 0 240 136" }: { name: Drawing; box?: string }) {
  return (
    <svg className={`art art-${name}`} viewBox={box} aria-hidden="true" focusable="false">
      {DRAWINGS[name]}
    </svg>
  );
}
