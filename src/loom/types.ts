export interface TokenCandidate {
  token: string;
  tokenId?: number;
  /** natural log probability (<= 0) */
  logprob: number;
  /** Math.exp(logprob) */
  prob: number;
}

export type TokenSource = "model" | "human-rescored" | "human-spliced";

export interface TokenSpan {
  /** sequential token index in node */
  index: number;
  /** inclusive UTF-16 code unit offset in full document */
  start: number;
  /** exclusive UTF-16 code unit offset in full document */
  end: number;
  /** exact substring === fullText.slice(start, end) */
  text: string;
  tokenId?: number;
  chosenLogprob: number;
  chosenProb: number;
  /**
   * True when the server did not report the chosen token's own logprob (it fell
   * outside the returned top-K). chosenLogprob is then an upper bound.
   */
  chosenIsBound?: boolean;
  /** Shannon entropy (nats) over the available topK: exact when residual ~ 0, otherwise a lower bound */
  entropy: number;
  /** Probability mass not covered by topK */
  residual: number;
  top1Top2Margin: number;
  source: TokenSource;
  topK: TokenCandidate[];
}

/** Half-open UTF-16 range. */
export interface TextRange {
  start: number;
  end: number;
}

export interface NodeMeta {
  model: string;
  temperature: number;
  topP: number;
  minP?: number;
  label?: string;
  pinned?: boolean;
  /** Working fork made by a manual edit; further edits mutate it in place until it is scored or extended. */
  dirty?: boolean;
}

export interface LoomNode {
  id: string;
  parentId: string | null;
  childrenIds: string[];
  createdAt: number;
  /** Offset in parent text where this branch diverges (null for root) */
  forkCharOffset: number | null;
  /** Full pristine text for this node */
  text: string;
  /** Sorted, non-overlapping TokenSpans covering the scored prefix */
  spans: TokenSpan[];
  /** Character offset up to which spans are valid; text beyond this is unscored */
  scoredUntilOffset: number;
  /** Sorted, non-overlapping ranges typed or pasted by the user. Survives rescoring. */
  human: TextRange[];
  meta: NodeMeta;
}

export interface Loom {
  version: 1;
  id: string;
  title: string;
  rootId: string;
  activeId: string;
  nodes: Record<string, LoomNode>;
}

/** What every provider emits: one decoded token with its local distribution. */
export interface ScoredToken {
  text: string;
  tokenId?: number;
  logprob: number;
  logprobIsBound?: boolean;
  topK: TokenCandidate[];
  /** Raw UTF-8 bytes when the server reports them; needed for tokens that split a character */
  bytes?: number[];
  /** False when the server returned text without any probability data */
  scored?: boolean;
}
