import type { EditorSurfaceAdapter } from "./types";

/** The page fades out this far above its lower edge, and below its upper one */
const FOOT = 26;
const HEAD = 14;

/**
 * Brings the place where two branches part into view, and moves the page no further than that takes: the words around it
 * are what tells the reader that they are still in the same text. If the place can be seen already, nothing moves.
 */
export function revealTurn(surface: EditorSurfaceAdapter, offset: number) {
  const { scroller } = surface;
  const end = surface.getValue().length;
  if (!end) return;
  const r = offset < end ? surface.getRectForRange(offset, offset + 1) : surface.getRectForRange(end - 1, end);
  const view = scroller.getBoundingClientRect();
  if (!r?.height) return surface.revealOffset(offset);
  const over = r.bottom + FOOT - view.bottom;
  if (r.top >= view.top + HEAD && over <= 0) return;
  // The whole view changes anyway, so the place may as well come to the middle of things.
  if (over <= 0 || over > view.height / 2) return surface.revealOffset(offset);
  // One line more, as only the last word of this one may have changed
  scroller.scrollTop += Math.ceil(over + (parseFloat(getComputedStyle(scroller).lineHeight) || 40));
}
