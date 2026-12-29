import { Glyph } from "./Glyph";

export function Playback({
  subject,
  held,
  onChange,
}: {
  subject: string;
  held: boolean;
  onChange: (held: boolean) => void;
}) {
  return (
    <button
      type="button"
      className="playback"
      aria-label={`${held ? "Play" : "Pause"} the ${subject}`}
      onClick={() => onChange(!held)}
    >
      <Glyph name={held ? "play" : "pause"} />
    </button>
  );
}
