import { isFork, type Lens, type Thresholds } from "../loom/lenses";
import type { TokenSpan } from "../loom/types";

/** What a raised word is made of. It colours the sides of its tile, and so the light around it. */
export type Side = "surprise" | "fork" | "human" | "override" | "splice" | "active";
export const SIDES: Side[] = ["surprise", "fork", "human", "override", "splice", "active"];

export interface Rise {
  /** Height above the page, in ems. A word without a rise lies flat. */
  h: number;
  side: Side;
}

/** Below this the model expected the word, so it stays flat and the page stays calm. */
export const FLAT_NATS = 1.2;
const TOP_NATS = 9.2;

export const surpriseHeight = (nats: number): number => (nats < FLAT_NATS ? 0 : 0.12 + (Math.min(nats, TOP_NATS) - FLAT_NATS) * 0.272);

/** How far a word stands out of the page in a lens. This is the whole meaning of height in Weft. */
export function rise(s: TokenSpan, lens: Lens, t: Thresholds): Rise | null {
  if (lens === "surprise") {
    const h = surpriseHeight(-s.chosenLogprob);
    return h ? { h, side: "surprise" } : null;
  }
  if (lens === "fork") return isFork(s, t) ? { h: s.entropy > t.forkEntropy + 0.9 ? 1.5 : 0.96, side: "fork" } : null;
  if (lens === "provenance") {
    if (s.source === "human-spliced") return { h: 0.9, side: "splice" };
    if (s.source === "human-rescored") return -s.chosenLogprob > t.overrideSurprise ? { h: 1.2, side: "override" } : { h: 0.6, side: "human" };
  }
  return null;
}

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}

/**
 * Tile outlines for the words of one line, given their text boxes from left to right.
 * A tile reaches a little past its word, and tiles that touch share the space between them.
 */
export function outlines(line: Box[], em: number): Box[] {
  const reach = 0.12 * em;
  const seam = 0.35;
  return line.map((b, i) => {
    const before = i ? b.x - (line[i - 1].x + line[i - 1].w) : Infinity;
    const after = i < line.length - 1 ? line[i + 1].x - (b.x + b.w) : Infinity;
    const l = Math.min(reach, Math.max(-seam, before / 2 - seam));
    const r = Math.min(reach, Math.max(-seam, after / 2 - seam));
    const h = 1.68 * em;
    return { x: b.x - l, y: b.y + b.h / 2 - h / 2, w: Math.max(1, b.w + l + r), h };
  });
}
