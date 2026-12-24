import type { ReactNode } from "react";

/**
 * The small signs on the phone's glass: its own (how it is connected and charged), and those of
 * the remote page, in the shapes pages/remote.tsx draws them in.
 */
const SIGNS = {
  signal: {
    box: "0 0 18 12",
    draw: (
      <g fill="currentColor">
        <rect x="0" y="8" width="3" height="4" rx="0.9" />
        <rect x="5" y="5.4" width="3" height="6.6" rx="0.9" />
        <rect x="10" y="2.7" width="3" height="9.3" rx="0.9" />
        <rect x="15" y="0" width="3" height="12" rx="0.9" />
      </g>
    ),
  },
  wifi: {
    box: "0 0 17 12",
    draw: (
      <g fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
        <path d="M1.4 4.3a10 10 0 0 1 14.2 0M4 7.1a6.4 6.4 0 0 1 9 0" />
        <path d="M8.5 10.3h.01" strokeWidth="2.6" />
      </g>
    ),
  },
  battery: {
    box: "0 0 27 13",
    draw: (
      <g fill="currentColor">
        <rect
          x="0.5"
          y="0.5"
          width="23"
          height="12"
          rx="3.8"
          fill="none"
          stroke="currentColor"
          strokeOpacity="0.4"
        />
        <path d="M25 4.4v4.2a2.2 2.2 0 0 0 0-4.2Z" opacity="0.5" />
        <rect x="2" y="2" width="20" height="9" rx="2.5" />
      </g>
    ),
  },
  back: { box: "0 0 20 20", draw: <path d="M12.5 4.5 7 10l5.5 5.5" strokeWidth="1.8" /> },
  more: { box: "0 0 20 20", draw: <path d="M4 10h.01M10 10h.01M16 10h.01" strokeWidth="3.2" /> },
  tune: {
    box: "0 0 20 20",
    draw: (
      <g strokeWidth="1.6">
        <path d="M3 6.5h6.5M13.5 6.5H17M3 13.5h3.5M10.5 13.5H17" />
        <circle cx="11.5" cy="6.5" r="2" />
        <circle cx="8.5" cy="13.5" r="2" />
      </g>
    ),
  },
  fold: { box: "0 0 12 12", draw: <path d="M4.5 2.5 8 6l-3.5 3.5" strokeWidth="1.5" /> },
  photo: {
    box: "0 0 24 24",
    draw: (
      <g strokeWidth="1.5">
        <rect x="3" y="3" width="18" height="18" rx="4" />
        <circle cx="8.5" cy="8.5" r="1.5" />
        <path d="m4 18 5-5 3 3 4-5 5 5" />
      </g>
    ),
  },
  send: { box: "0 0 16 16", draw: <path d="M8 13V3.5M3.5 8 8 3.5 12.5 8" strokeWidth="1.8" /> },
  plus: { box: "0 0 16 16", draw: <path d="M8 3v10M3 8h10" strokeWidth="1.8" /> },
  check: { box: "0 0 16 16", draw: <path d="m3.4 8.4 3 3 6.2-6.8" strokeWidth="1.8" /> },
  again: {
    box: "0 0 16 16",
    draw: <path d="M3.2 8a4.9 4.9 0 1 0 1.6-3.6M4.4 2.2v2.6H7" strokeWidth="1.5" />,
  },
  stop: {
    box: "0 0 10 10",
    draw: <rect x="1" y="1" width="8" height="8" rx="1.5" fill="currentColor" stroke="none" />,
  },
} as const satisfies Readonly<Record<string, { box: string; draw: ReactNode }>>;

export type SignName = keyof typeof SIGNS;

export function Sign({ name }: { name: SignName }) {
  const { box, draw } = SIGNS[name];
  return (
    <svg className={`sign sign-${name}`} viewBox={box} aria-hidden="true" focusable="false">
      <g fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round">
        {draw}
      </g>
    </svg>
  );
}

/** How it is connected and charged, and the time where nothing larger says it. */
export function StatusBar({ time = true }: { time?: boolean }) {
  return (
    <p className="handset-status">
      <span>{time ? "9:41" : null}</span>
      <Sign name="signal" />
      <Sign name="wifi" />
      <Sign name="battery" />
    </p>
  );
}

/**
 * A phone, whole: its metal and its buttons, the black edge of its glass, and on the glass whatever
 * it shows. All of it is measured in the phone's own points, 390 across the glass as the remote
 * page is, and `--pt` (phone.css) says how large one is on this page.
 */
export function Phone({ children }: { children: ReactNode }) {
  return (
    <div className="handset">
      <i className="handset-key" data-key="action" />
      <i className="handset-key" data-key="louder" />
      <i className="handset-key" data-key="softer" />
      <i className="handset-key" data-key="power" />
      <div className="handset-glass ui">
        {children}
        <i className="handset-island" />
        <i className="handset-swipe" />
      </div>
    </div>
  );
}
