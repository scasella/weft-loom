import { describe, expect, it } from "vitest";
import { BRANCH_MS, LENS_MS, risen, SINK_MS, sunk, turned } from "../src/relief/glide";

const steps = (to: number) => Array.from({ length: to + 1 }, (_, i) => i);

describe("a change of branch or lens", () => {
  it("starts from what was there and ends exactly at what is there now", () => {
    expect([sunk(0), risen(0), turned(0)]).toEqual([1, 0, 0]);
    expect([sunk(SINK_MS), risen(BRANCH_MS), turned(LENS_MS)]).toEqual([0, 1, 1]);
    expect([sunk(9999), risen(9999), turned(9999)]).toEqual([0, 1, 1]);
  });
  it("only ever goes one way", () => {
    for (const t of steps(400)) {
      expect(sunk(t + 1)).toBeLessThanOrEqual(sunk(t));
      expect(risen(t + 1)).toBeGreaterThanOrEqual(risen(t));
      expect(turned(t + 1)).toBeGreaterThanOrEqual(turned(t));
    }
  });
  it("lets new tiles wait until the old ones are all but gone", () => {
    for (const t of steps(400)) expect(Math.min(sunk(t), risen(t))).toBeLessThan(0.2);
  });
});
