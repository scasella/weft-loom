import { candidate } from "../src/loom/math";
import type { ScoredToken } from "../src/loom/types";

export const tok = (text: string, logprob = -0.5, alts: [string, number][] = []): ScoredToken => ({
  text,
  logprob,
  topK: [[text, logprob] as [string, number], ...alts].map(([t, lp]) => candidate(t, lp)),
});
export const toks = (...texts: string[]) => texts.map((t) => tok(t, -0.5, [[" alt", -1.5]]));
