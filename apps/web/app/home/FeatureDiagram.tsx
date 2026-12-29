import type { CSSProperties } from "react";

/** A line runs through the drawings. The blue part traces the path the work takes. */
function Trace({ d }: { d: string }) {
  return (
    <g>
      <path className="route-ink" d={d} pathLength="1" />
      <path className="route-light" d={d} pathLength="1" />
    </g>
  );
}

function Joint({ x, y = 48, end = false }: { x: number; y?: number; end?: boolean }) {
  return (
    <g transform={`translate(${x} ${y})`}>
      <circle className="route-node" r="5" />
      {end && <circle className="route-pin" r="2.4" />}
    </g>
  );
}

const VOICE = [8, 14, 26, 18, 10, 24, 44, 34, 22, 42, 68, 50, 24, 12, 30, 50, 34, 22, 28, 16, 8];
const DIAGRAMS = {
  projects: (
    <>
      <path d="M28 48H196" />
      <Trace d="M49 48C72 48 69 20 92 20H167" />
      <Trace d="M90 48C113 48 110 76 133 76H180" />
      <Joint x={49} />
      <Joint x={90} />
      <Joint x={116} y={20} />
      <Joint x={167} y={20} end />
      <Joint x={180} y={76} end />
      <Joint x={162} />
    </>
  ),
  agents: (
    <>
      <path d="M37 71H74C115 71 109 25 150 25H183m-8-8 8 8-8 8" />
      <path className="route-cut" d="M37 25H74C115 25 109 71 150 71H183" />
      <Trace d="M37 25H74C115 25 109 71 150 71H183m-8-8 8 8-8 8" />
      <Joint x={41} y={25} end />
      <Joint x={41} y={71} />
      <Joint x={112} y={48} end />
    </>
  ),
  automation: (
    <>
      <path d="M36 48H188M64 48C88 48 81 20 105 20H188M64 48C88 48 81 76 105 76H188" />
      <Trace d="M36 48H64C88 48 81 20 105 20H188" />
      <Joint x={36} />
      <Joint x={64} end />
      {[20, 48, 76].map((y) => (
        <g key={y} transform={`translate(154 ${y})`}>
          <rect className="route-node" x="-16" y="-9" width="32" height="18" rx="5" />
          <path className="route-ink" pathLength="1" d={y === 20 ? "M-5 0l3 3 6-6" : "M-5 0H5"} />
        </g>
      ))}
    </>
  ),
  tools: (
    <>
      <rect className="route-node" x="54" y="16" width="116" height="64" rx="8" />
      <path d="M54 32H170M63 24h1M70 24h1M77 24h1" />
      <Trace d="M69 49l7 7-7 7M83 63h13" />
      <path d="M110 49h22M110 56h42M110 63h33" />
    </>
  ),
  review: (
    <>
      <rect className="route-node" x="43" y="18" width="110" height="60" rx="8" />
      <path d="M43 34H153M53 26h1M60 26h1M67 26h1M57 48h11M57 58h11M57 68h11" />
      <Trace d="M79 48h46M79 58h30M79 68h35" />
      <circle className="route-cut" cx="158" cy="55" r="22" />
      <circle className="route-node" cx="158" cy="55" r="22" />
      <Trace d="M148 55l7 7 13-14" />
    </>
  ),
  remote: (
    <>
      <rect className="route-node" x="26" y="23" width="74" height="46" rx="6" />
      <path d="M63 69V76M48 76H78" />
      <rect className="route-node" x="158" y="17" width="34" height="62" rx="7" />
      <path d="M171 23h8M171 73h8" />
      <Trace d="M65 48H173" />
      <Joint x={65} end />
      <Joint x={173} end />
    </>
  ),
  preferences: VOICE.map((height, index) => {
    const x = 32 + index * 8;
    return (
      <path
        key={x}
        className="route-wave"
        d={`M${x} ${48 - height / 2}v${height}`}
        style={{ "--n": index } as CSSProperties}
      />
    );
  }),
};

export type Diagram = keyof typeof DIAGRAMS;

export function FeatureDiagram({ name }: { name: Diagram }) {
  return (
    <svg
      className="feature-diagram"
      viewBox="0 0 224 96"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      data-reveal="trace"
      aria-hidden="true"
      focusable="false"
    >
      <path className="route-grid" d="M0 48H224" strokeDasharray="0.1 5" />
      {DIAGRAMS[name]}
    </svg>
  );
}
