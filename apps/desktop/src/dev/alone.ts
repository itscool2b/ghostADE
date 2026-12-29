/** What main.tsx does before the first paint, for a fixture page that is opened without it. */
import { initializeAppearance } from "../lib/appearance";
import { keepRingsForKeys } from "../lib/quietFocus";
import { keepBarRoom } from "../lib/scrollBar";

initializeAppearance();
keepBarRoom();
keepRingsForKeys();
