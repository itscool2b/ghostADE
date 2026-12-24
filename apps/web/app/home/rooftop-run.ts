/**
 * What the page knows of Rooftop before the game is loaded (rooftop-game.ts): the run it plays by
 * itself, as the steps it jumps at, how many steps a run to the flag takes, and how many coins there
 * are. static.test.mjs plays the run and holds all three to it.
 */
export const SHOWN: readonly number[] = [140, 290, 442, 626, 840, 980];
export const LENGTH = 1215;
export const COINS = 6;
