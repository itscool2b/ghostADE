import { Folder, FolderOpen } from "lucide-react";
import { useState } from "react";
import { errorMessage } from "../../lib/errors";
import { DEFAULT_GENERAL } from "../../lib/setup";
import { projectName } from "../chat/ChatList";
import { Select, type SelectChoice } from "../Select";
import type { Preferences } from "./preferences";
import { Row } from "./SettingsRow";

/** The row that opens the computer's own folder picker. */
const PICK = "pick";

const glyph = <Folder size={16} aria-hidden="true" />;

/**
 * Settings, Chats: the folder that chats without a folder get theirs in. Ghost's own, in the home
 * folder, until the person picks another.
 */
export function LoosePlaceRow({
  prefs,
  pickFolder,
}: {
  readonly prefs: Preferences;
  /** The computer's folder picker; without it the choice is only what is saved. */
  readonly pickFolder: (() => Promise<string | null>) | undefined;
}) {
  const [error, setError] = useState<string | null>(null);
  const place = (prefs.shown?.general ?? DEFAULT_GENERAL).loose_chats_folder;
  const choices: SelectChoice[] = [
    { value: "", label: "Ghost, in your home folder", disabled: false, icon: glyph },
    ...(place
      ? [{ value: place, label: projectName(place), disabled: false, icon: glyph, title: place }]
      : []),
    ...(pickFolder
      ? [
          {
            value: PICK,
            label: "Choose a folder…",
            disabled: false,
            icon: <FolderOpen size={16} aria-hidden="true" />,
            acts: true,
          },
        ]
      : []),
  ];
  const save = (folder: string | null) => prefs.change({ type: "loose_chats_folder", folder });
  const pick = async () => {
    try {
      const folder = await pickFolder?.();
      if (folder) save(folder);
    } catch (reason) {
      setError(errorMessage(reason));
    }
  };
  return (
    <Row
      title="Where chats without a folder keep their files"
      detail={
        error ? (
          <span role="alert">{error}</span>
        ) : (
          `Each gets a folder of its own${place ? ` in ${place}` : ""}. Chats you already have stay where they are.`
        )
      }
    >
      <Select
        className="g-select settings-control settings-select"
        aria-label="Where chats without a folder keep their files"
        data-testid="settings-loose-place"
        value={place ?? ""}
        choices={choices}
        disabled={!prefs.saved}
        onChange={(event) => {
          const chosen = event.currentTarget.value;
          setError(null);
          if (chosen === PICK) void pick();
          else save(chosen || null);
        }}
      />
    </Row>
  );
}
