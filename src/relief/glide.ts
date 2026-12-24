/*
 * What a change of branch or lens does to the tiles, in ms since the first picture of it. These two are planned from start
 * to end, because the reader is meant to see what became of what. Everything else, like a word that has just been written,
 * goes to its height by itself.
 */
const part = (t: number, from: number, took: number) => Math.min(1, Math.max(0, (t - from) / took));

/** How much is left of an old tile, past the place where two branches part */
export const sunk = (t: number) => 1 - part(t, 0, 110) ** 2;
/** How far a new tile has come. It waits for the old ones to be gone. */
export const risen = (t: number) => 1 - (1 - part(t, 100, 230)) ** 3;
/** How far a tile that stays has come from what it was to what it is now */
export const turned = (t: number) => {
  const k = part(t, 0, 220);
  return k * k * (3 - 2 * k);
};
export const SINK_MS = 110;
/** When all of this is over, for a new branch and for a new lens */
export const BRANCH_MS = 330;
export const LENS_MS = 220;
