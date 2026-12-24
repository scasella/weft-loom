import { candidate } from "../../loom/math";
import type { TokenCandidate } from "../../loom/types";

/** log(sum(exp(x))), without overflow. Subtract it from a logit to get a logprob. */
export function logSumExp(row: Float32Array): number {
  let max = -Infinity;
  for (let i = 0; i < row.length; i++) if (row[i] > max) max = row[i];
  let sum = 0;
  for (let i = 0; i < row.length; i++) sum += Math.exp(row[i] - max);
  return max + Math.log(sum);
}

/** The k likeliest tokens, best first. */
export function topCandidates(row: Float32Array, lse: number, k: number, spell: (id: number) => string): TokenCandidate[] {
  const ids: number[] = [];
  for (let i = 0; i < row.length; i++) {
    if (ids.length === k && row[i] <= row[ids[k - 1]]) continue;
    let at = ids.length;
    while (at > 0 && row[ids[at - 1]] < row[i]) at--;
    ids.splice(at, 0, i);
    if (ids.length > k) ids.pop();
  }
  return ids.map((id) => candidate(spell(id), row[id] - lse, id));
}

export interface SamplingOptions {
  temperature: number;
  topP: number;
  minP: number;
}

/**
 * Draws a token in llama.cpp's order: top-p and min-p cut the model's own
 * distribution, and temperature then reshapes what is left. `random` is in [0, 1).
 */
export function sample(row: Float32Array, lse: number, o: SamplingOptions, random: number): number {
  let best = 0;
  for (let i = 1; i < row.length; i++) if (row[i] > row[best]) best = i;
  if (o.temperature <= 0) return best;

  const floor = o.minP > 0 ? row[best] + Math.log(o.minP) : -Infinity;
  let ids: number[] = [];
  for (let i = 0; i < row.length; i++) if (row[i] >= floor) ids.push(i);
  if (o.topP < 1) {
    ids.sort((a, b) => row[b] - row[a]);
    let mass = 0;
    let n = 0;
    while (n < ids.length && mass < o.topP) mass += Math.exp(row[ids[n++]] - lse);
    ids = ids.slice(0, n);
  }
  const weights = ids.map((i) => Math.exp((row[i] - row[best]) / o.temperature));
  let left = random * weights.reduce((a, b) => a + b, 0);
  for (let i = 0; i < ids.length; i++) if ((left -= weights[i]) < 0) return ids[i];
  return ids[ids.length - 1];
}

/** Small seeded generator (mulberry32), so a branch can be repeated. */
export function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
