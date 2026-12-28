/** What main.tsx does before the first paint, for a fixture page that is opened without it. */
import { keepRingsForKeys } from "../lib/quietFocus";
import { keepBarRoom } from "../lib/scrollBar";

keepBarRoom();
keepRingsForKeys();
