import type { AppearancePreference } from "../../bindings";
import type { ResolvedAppearance } from "../../lib/appearance";
import { useResolvedAppearance } from "../../lib/hooks";
import { ThemeWindow } from "./ThemeWindow";

/** Ghost's two looks. */
export const MODES: readonly { readonly value: ResolvedAppearance; readonly name: string }[] = [
  { value: "light", name: "Light" },
  { value: "dark", name: "Dark" },
];

/**
 * The radios that choose light or dark: what one of them is given. While Ghost follows the computer
 * the look it wears is marked, and a press on that one chooses it for good as well, which a radio
 * that is on already would not tell of by itself.
 */
export function useModes(
  value: AppearancePreference,
  onChange: (value: ResolvedAppearance) => void,
) {
  const worn = useResolvedAppearance();
  const shown = value === "system" ? worn : value;
  return (mode: ResolvedAppearance) => ({
    type: "radio" as const,
    value: mode,
    checked: shown === mode,
    onChange: () => onChange(mode),
    onClick: value === "system" && shown === mode ? () => onChange(mode) : undefined,
  });
}

/**
 * Light or dark, as two pictures of the window. One radio group: arrow keys move, and a choice
 * applies at once.
 */
export function AppearanceModes({
  value,
  disabled,
  onChange,
}: {
  readonly value: AppearancePreference;
  readonly disabled: boolean;
  readonly onChange: (value: ResolvedAppearance) => void;
}) {
  const radio = useModes(value, onChange);
  return (
    <fieldset className="appearance-modes" disabled={disabled} data-testid="settings-appearance">
      <legend className="sr-only">Appearance</legend>
      {MODES.map((mode) => (
        <label
          key={mode.value}
          className="g-choice g-choice-picture appearance-mode"
          data-testid={`appearance-${mode.value}`}
        >
          <input name="settings-appearance" {...radio(mode.value)} />
          <ThemeWindow appearance={mode.value} className="g-choice-art" />
          <span className="g-choice-name">{mode.name}</span>
        </label>
      ))}
    </fieldset>
  );
}
