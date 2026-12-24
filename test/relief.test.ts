import { describe, expect, it } from "vitest";
import { hinge } from "../src/components/hinge";
import { DEFAULT_THRESHOLDS } from "../src/loom/lenses";
import type { TokenSpan } from "../src/loom/types";
import { FLAT_NATS, outlines, rise, surpriseHeight } from "../src/relief/tiles";

const t = DEFAULT_THRESHOLDS;
const token = (patch: Partial<TokenSpan>) => ({ chosenLogprob: -0.1, chosenProb: 0.9, entropy: 0.2, top1Top2Margin: 0.8, source: "generated", topK: [], ...patch }) as unknown as TokenSpan;

describe("height", () => {
  it("leaves expected words flat, and rises with surprise up to a limit", () => {
    expect(surpriseHeight(0)).toBe(0);
    expect(surpriseHeight(FLAT_NATS - 0.01)).toBe(0);
    const heights = [1.2, 2, 4, 6, 9].map(surpriseHeight);
    expect(heights[0]).toBeGreaterThan(0);
    expect(heights).toEqual([...heights].sort((a, b) => a - b));
    expect(new Set(heights).size).toBe(heights.length);
    expect(surpriseHeight(40)).toBe(surpriseHeight(9.2));
  });
  it("means something different in each lens", () => {
    const odd = token({ chosenLogprob: -7 });
    const fork = token({ entropy: t.forkEntropy + 0.1, top1Top2Margin: 0 });
    const open = token({ entropy: t.forkEntropy + 1, top1Top2Margin: 0 });
    expect(rise(odd, "surprise", t)?.side).toBe("surprise");
    expect(rise(odd, "fork", t)).toBeNull();
    expect(rise(fork, "fork", t)?.side).toBe("fork");
    expect(rise(open, "fork", t)!.h).toBeGreaterThan(rise(fork, "fork", t)!.h);
    expect(rise(odd, "provenance", t)).toBeNull();
    expect(rise(token({ source: "human-spliced" }), "provenance", t)?.side).toBe("splice");
    expect(rise(token({ source: "human-rescored" }), "provenance", t)?.side).toBe("human");
    expect(rise(token({ source: "human-rescored", chosenLogprob: -20 }), "provenance", t)?.side).toBe("override");
    expect(rise(odd, "clean", t)).toBeNull();
  });
});

describe("outlines", () => {
  const box = (x: number, w: number) => ({ x, y: 10, w, h: 24 });
  it("never overlap, and cover their words", () => {
    // Touching, a narrow space, and a wide gap
    const line = [box(0, 50), box(50, 30), box(86, 40), box(200, 60)];
    const tiles = outlines(line, 20);
    for (let i = 1; i < tiles.length; i++) expect(tiles[i].x).toBeGreaterThan(tiles[i - 1].x + tiles[i - 1].w);
    for (const [i, tile] of tiles.entries()) {
      expect(tile.x).toBeLessThanOrEqual(line[i].x + 0.5);
      expect(tile.x + tile.w).toBeGreaterThanOrEqual(line[i].x + line[i].w - 0.5);
      expect(tile.y + tile.h / 2).toBe(22);
    }
  });
  it("keep a very thin token visible", () => {
    expect(outlines([box(0, 10), box(10, 0.2), box(10.2, 10)], 20)[1].w).toBeGreaterThanOrEqual(1);
  });
});

/** The figures are from an open iPhone Duo held upright: a window of 951 px. */
describe("hinge", () => {
  it("is in the middle of the window, whatever Safari shows above the page", () => {
    for (const bar of [0, 84, 132]) expect(Math.abs(bar + hinge(951 - bar, 951) - 951 / 2)).toBeLessThanOrEqual(0.5);
  });
  it("does not believe the height of the other screen", () => {
    expect(hinge(867, 669)).toBe(hinge(867, 951));
    expect(hinge(867, 0)).toBe(hinge(867, 951));
  });
});
