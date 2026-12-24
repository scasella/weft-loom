import { describe, expect, it } from "vitest";
import { candidate, distributionStats, isEntropyExact, outsideTopKBound, surpriseBin, SURPRISE_EDGES } from "../src/loom/math";

const dist = (...p: number[]) => p.map((x, i) => candidate(`t${i}`, Math.log(x)));

describe("distributionStats", () => {
  it("matches the closed form for a uniform distribution", () => {
    const { entropy, residual, margin } = distributionStats(dist(0.25, 0.25, 0.25, 0.25));
    expect(entropy).toBeCloseTo(Math.log(4), 10);
    expect(residual).toBeCloseTo(0, 10);
    expect(margin).toBeCloseTo(0, 10);
    expect(isEntropyExact(residual)).toBe(true);
  });

  it("reports uncovered mass, making the entropy a lower bound", () => {
    const { entropy, residual, margin } = distributionStats(dist(0.5, 0.2));
    expect(entropy).toBeCloseTo(-(0.5 * Math.log(0.5) + 0.2 * Math.log(0.2)), 10);
    expect(residual).toBeCloseTo(0.3, 10);
    expect(margin).toBeCloseTo(0.3, 10);
    expect(isEntropyExact(residual)).toBe(false);
    // Any full distribution completing this one has at least this entropy.
    expect(distributionStats(dist(0.5, 0.2, 0.2, 0.1)).entropy).toBeGreaterThan(entropy);
  });

  it("does not need sorted input", () => {
    expect(distributionStats(dist(0.1, 0.6, 0.3)).margin).toBeCloseTo(0.3, 10);
  });

  it("handles certain, single-candidate, empty and over-full lists", () => {
    expect(distributionStats(dist(1))).toEqual({ entropy: 0, residual: 0, margin: 1 });
    expect(distributionStats(dist(0.6)).margin).toBeCloseTo(0.2, 10); // the unseen runner-up could hold 0.4
    expect(distributionStats([])).toEqual({ entropy: 0, residual: 1, margin: 0 });
    expect(distributionStats(dist(0.7, 0.31)).residual).toBe(0);
  });

  it("accepts -Infinity and positive rounding noise", () => {
    expect(candidate("x", -Infinity).prob).toBeLessThan(1e-40);
    expect(candidate("x", 1e-7).logprob).toBe(0);
    expect(Number.isFinite(distributionStats([candidate("x", -Infinity), candidate("y", 0)]).entropy)).toBe(true);
  });

  it("bounds tokens outside the top-K by the smaller of the tail and the last candidate", () => {
    expect(outsideTopKBound(dist(0.5, 0.2))).toBeCloseTo(Math.log(0.2), 10);
    expect(outsideTopKBound(dist(0.9, 0.09))).toBeCloseTo(Math.log(0.01), 6);
  });
});

it("puts surprise into 8 bins with inclusive lower edges", () => {
  expect(surpriseBin(0)).toBe(0);
  SURPRISE_EDGES.forEach((e, i) => {
    expect(surpriseBin(-e)).toBe(i + 1);
    expect(surpriseBin(-e + 1e-9)).toBe(i);
  });
  expect(surpriseBin(-99)).toBe(7);
});
