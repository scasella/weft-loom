import type { TokenCandidate } from "./types";

export const NATS_TO_BITS = 1 / Math.LN2;

/** Below this much uncovered mass we call top-K entropy exact. */
export const EXACT_RESIDUAL = 1e-3;

export function candidate(token: string, logprob: number, tokenId?: number): TokenCandidate {
  // Servers report slightly positive values from rounding and -9999/-Infinity for "never".
  const lp = Number.isFinite(logprob) ? Math.min(0, logprob) : -100;
  const c: TokenCandidate = { token, logprob: lp, prob: Math.exp(lp) };
  if (tokenId !== undefined) c.tokenId = tokenId;
  return c;
}

export interface DistributionStats {
  /** -sum p ln p over the listed candidates */
  entropy: number;
  /** max(0, 1 - sum p) */
  residual: number;
  /** p1 - p2; 1-candidate lists use p2 = min(p1, residual), the largest it could be */
  margin: number;
}

export function distributionStats(topK: readonly TokenCandidate[]): DistributionStats {
  let h = 0;
  let mass = 0;
  let p1 = 0;
  let p2 = 0;
  for (const { prob: p, logprob } of topK) {
    if (p > 0) h -= p * logprob;
    mass += p;
    if (p > p1) {
      p2 = p1;
      p1 = p;
    } else if (p > p2) {
      p2 = p;
    }
  }
  const residual = Math.max(0, 1 - mass);
  if (topK.length === 1) p2 = Math.min(p1, residual);
  return { entropy: Math.max(0, h), residual, margin: Math.max(0, p1 - p2) };
}

export function isEntropyExact(residual: number): boolean {
  return residual <= EXACT_RESIDUAL;
}

export function sortCandidates(topK: TokenCandidate[]): TokenCandidate[] {
  return [...topK].sort((a, b) => b.logprob - a.logprob);
}

/** Largest logprob a token outside the listed top-K can have. */
export function outsideTopKBound(topK: readonly TokenCandidate[]): number {
  if (!topK.length) return 0;
  const { residual } = distributionStats(topK);
  const smallest = Math.min(...topK.map((c) => c.prob));
  const p = Math.min(residual, smallest);
  return p > 0 ? Math.log(p) : -100;
}

/** Surprise lens: -ln p upper edges for bins 0..6; bin 7 is everything above. */
export const SURPRISE_EDGES = [0.1, 0.35, 0.7, 1.2, 2, 3.2, 5] as const;

export function surpriseBin(logprob: number): number {
  const s = -logprob;
  let bin = 0;
  while (bin < SURPRISE_EDGES.length && s >= SURPRISE_EDGES[bin]) bin++;
  return bin;
}
