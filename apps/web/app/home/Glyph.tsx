/**
 * The small line icons of the app where it is drawn on the page, and of the page's own round
 * buttons: sixteen units, one weight, in the colour of what they stand beside. Always decorative.
 */
const PATHS = {
  compose:
    "M8.5 3H4.2A1.7 1.7 0 0 0 2.5 4.7v7.1a1.7 1.7 0 0 0 1.7 1.7h7.1a1.7 1.7 0 0 0 1.7-1.7V7.5M6.2 9.8l.4-2 5.3-5.3a1.1 1.1 0 0 1 1.6 1.6L8.2 9.4Z",
  folder:
    "M2 5.2V4a1.2 1.2 0 0 1 1.2-1.2h2.5l1.5 1.7h5.6A1.2 1.2 0 0 1 14 5.7v5.9a1.2 1.2 0 0 1-1.2 1.2H3.2A1.2 1.2 0 0 1 2 11.6Z",
  file: "M9 2.2H4.7a1.2 1.2 0 0 0-1.2 1.2v9.2a1.2 1.2 0 0 0 1.2 1.2h6.6a1.2 1.2 0 0 0 1.2-1.2V5.7ZM9 2.2v3.5h3.5M5.8 8.6h4.4M5.8 11h3",
  terminal: "m3 4.5 3.3 3.3L3 11.1M8 11.6h5",
  pencil: "m3 13 .6-2.7 7.3-7.3a1.45 1.45 0 0 1 2.1 2.1l-7.3 7.3Z",
  plus: "M8 3v10M3 8h10",
  shield: "M8 2.2 3.4 4v3.6c0 2.9 1.9 5 4.6 6.2 2.7-1.2 4.6-3.3 4.6-6.2V4Z",
  chevron: "m5 6.6 3 3 3-3",
  up: "M8 12.8V3.4M4.1 7.2 8 3.3l3.9 3.9",
  replay: "M3.2 8a4.9 4.9 0 1 0 1.6-3.6M4.4 2.2v2.6H7",
  stop: "M5.2 5.2h5.6v5.6H5.2Z",
  pause: "M5.8 4v8M10.2 4v8",
  play: "M5.2 3.8v8.4L12 8Z",
  step: "M4 4v8l5.6-4ZM11.8 4v8",
  game: "M4.8 4.6h6.4a2.6 2.6 0 0 1 2.5 2l.7 3.2c.4 2-1.6 2.8-2.8 1.4L10.4 10H5.6l-1.2 1.2C3.2 12.6 1.2 11.8 1.6 9.8l.7-3.2a2.6 2.6 0 0 1 2.5-2ZM4.6 7.4h2M5.6 6.4v2M10.2 7.8h.1M11.4 6.8h.1",
  point: "M8 1.8v2.4M8 11.8v2.4M1.8 8h2.4M11.8 8h2.4M8 5.2a2.8 2.8 0 1 0 .01 0",
  tune: "M3 4.8h5M11 4.8h2M9.5 3.3v3M3 11.2h2M8 11.2h5M6.5 9.7v3",
  check: "m3.4 8.4 3 3 6.2-6.8",
  close: "m4 4 8 8M12 4l-8 8",
  left: "M12.5 8h-9M7 4.2 3.2 8 7 11.8",
  right: "M3.5 8h9M9 4.2 12.8 8 9 11.8",
  branch:
    "M5 3.4v6.2M5 9.6a1.7 1.7 0 1 0 .01 0M11 3.2a1.7 1.7 0 1 0 .01 0M11 6.6c0 2.2-2.4 2.6-4.4 3.4",
  search: "M7.2 2.8a4.4 4.4 0 1 0 .01 0M10.4 10.4l3 3",
  notes:
    "M4.6 5V3.6a1 1 0 0 1 1-1h6.8a1 1 0 0 1 1 1v6.8a1 1 0 0 1-1 1H11M3.6 5h6.8a1 1 0 0 1 1 1v6.8a1 1 0 0 1-1 1H3.6a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1ZM5 8.2h4M5 10.6h2.6",
  key: "M5.4 7.6a2.9 2.9 0 1 0 .01 0M7.5 8.4l5.3-5.3M10.6 5.3l1.9 1.9M12.2 3.7l1.4 1.4",
  queue: "M3 4h10M3 8h6M3 12h4M11 9.6l2.4 2.4-2.4 2.4",
  tasks: "M3 3.2h10v3.4H3ZM3 9.4h10v3.4H3ZM5 4.9h2.6M5 11.1h4.6",
  phone:
    "M5.4 1.8h5.2a1.3 1.3 0 0 1 1.3 1.3v9.8a1.3 1.3 0 0 1-1.3 1.3H5.4a1.3 1.3 0 0 1-1.3-1.3V3.1a1.3 1.3 0 0 1 1.3-1.3ZM7 12h2",
  lock: "M4.2 7.2h7.6v5.6H4.2ZM5.8 7.2V5.4a2.2 2.2 0 0 1 4.4 0v1.8",
  screen: "M2.4 3.4h11.2v7.2H2.4ZM6 13.2h4M8 10.6v2.6",
  mic: "M8 2a2 2 0 0 1 2 2v3.6a2 2 0 0 1-4 0V4a2 2 0 0 1 2-2ZM3.8 7.6a4.2 4.2 0 0 0 8.4 0M8 11.8v2.2",
  speaker:
    "M2.6 6.2h2.2L8 3.6v8.8L4.8 9.8H2.6ZM10.4 6a2.8 2.8 0 0 1 0 4M12.2 4.2a5.4 5.4 0 0 1 0 7.6",
  sides: "M5.6 5 2.6 8l3 3M10.4 5l3 3-3 3",
  drop: "M8 2.2c2.3 2.7 3.9 4.7 3.9 6.9a3.9 3.9 0 0 1-7.8 0c0-2.2 1.6-4.2 3.9-6.9ZM8 11a2 2 0 0 1-2-2",
} as const;

export type GlyphName = keyof typeof PATHS;

export function Glyph({ name }: { name: GlyphName }) {
  return (
    <svg className="glyph" viewBox="0 0 16 16" aria-hidden="true" focusable="false">
      <path d={PATHS[name]} />
    </svg>
  );
}
