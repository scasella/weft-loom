import { describe, expect, it } from "vitest";
import { logSumExp, sample, seeded, topCandidates } from "../src/providers/browser/sampling";
import { vocabPieceBytes } from "../src/providers/normalize";

const probs = [0.5, 0.25, 0.15, 0.07, 0.03];
const row = Float32Array.from(probs, (p) => Math.log(p) + 900); // large offset: exp() alone would overflow
const lse = logSumExp(row);
const all = { temperature: 1, topP: 1, minP: 0 };

/** Share of draws that land on each token, sweeping the whole range evenly. */
const shares = (o: typeof all, n = 20000) => {
  const c = [0, 0, 0, 0, 0];
  for (let i = 0; i < n; i++) c[sample(row, lse, o, (i + 0.5) / n)]++;
  return c.map((x) => x / n);
};

describe("in-browser sampling", () => {
  it("normalises without overflow and lists the best candidates in order", () => {
    const top = topCandidates(row, lse, 3, (id) => `t${id}`);
    expect(top.map((c) => c.token)).toEqual(["t0", "t1", "t2"]);
    top.forEach((c, i) => expect(c.prob).toBeCloseTo(probs[i], 3));
    const shuffled = Float32Array.from([1, 5, 3, 5, 2]);
    expect(topCandidates(shuffled, logSumExp(shuffled), 9, String).map((c) => c.tokenId)).toEqual([1, 3, 2, 4, 0]);
  });

  it("draws in proportion to the model's probabilities", () => {
    shares(all).forEach((s, i) => expect(s).toBeCloseTo(probs[i], 2));
  });

  it("applies temperature, top-p and min-p", () => {
    expect(shares({ ...all, temperature: 0 })).toEqual([1, 0, 0, 0, 0]);
    const cool = probs.map((p) => p ** 2);
    const z = cool.reduce((a, b) => a + b);
    shares({ ...all, temperature: 0.5 }).forEach((s, i) => expect(s).toBeCloseTo(cool[i] / z, 2));
    expect(shares({ ...all, topP: 0.6 }).map((s) => s > 0)).toEqual([true, true, false, false, false]);
    expect(shares({ ...all, minP: 0.2 }).map((s) => s > 0)).toEqual([true, true, true, false, false]);
  });

  it("repeats a branch from its seed", () => {
    const take = (s: number) => Array.from({ length: 5 }, seeded(s));
    expect(take(7)).toEqual(take(7));
    expect(take(7)).not.toEqual(take(8));
    for (const x of take(7)) expect(x >= 0 && x < 1).toBe(true);
  });

  it("spells vocabulary pieces as bytes", () => {
    expect(vocabPieceBytes("\u0120the")).toEqual([32, 116, 104, 101]);
    expect(vocabPieceBytes("\u00f0\u0141")).toEqual([0xf0, 0x9f]);
    expect(vocabPieceBytes("\u4f60")).toBeUndefined();
  });
});
