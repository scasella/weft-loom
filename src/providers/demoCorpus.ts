import raw from "../loom/demo-corpus.json";
import { candidate } from "../loom/math";
import type { ScoredToken, TokenCandidate } from "../loom/types";

/*
 * Recorded from a real model by scripts/build-demo.mjs. Packed as
 * [vocabIndex, logprob * 1000, [candidateIndex, logprob * 1000, ...]].
 */
type Packed = [number, number | null, number[]];
interface Corpus {
  model: string;
  prompt: string;
  promptToks: Packed[];
  seqs: { from: [number, number] | null; toks: Packed[] }[];
  vocab: string[];
  ids: number[];
}

const corpus = raw as unknown as Corpus;
export const DEMO_MODEL = corpus.model;
export const DEMO_PROMPT = corpus.prompt;

export interface CorpusToken extends ScoredToken {
  v: number;
}

function unpack([v, lp, cands]: Packed): CorpusToken {
  const topK: TokenCandidate[] = [];
  for (let i = 0; i < cands.length; i += 2) topK.push(candidate(corpus.vocab[cands[i]], cands[i + 1] / 1000, corpus.ids[cands[i]]));
  const t: CorpusToken = { v, text: corpus.vocab[v], tokenId: corpus.ids[v], logprob: (lp ?? 0) / 1000, topK };
  if (lp === null) t.scored = false;
  return t;
}

export interface Sequence {
  /** Every token from the start of the prompt */
  tokens: CorpusToken[];
  /** starts[i] is the character offset of tokens[i] */
  starts: number[];
  text: string;
  /** Token index where this sequence leaves its source */
  forkToken: number;
}

export const promptTokens = corpus.promptToks.map(unpack);

export const sequences: Sequence[] = [];
for (const s of corpus.seqs) {
  const base = s.from ? sequences[s.from[0]].tokens.slice(0, sequences[s.from[0]].forkToken + s.from[1]) : promptTokens;
  const tokens = [...base, ...s.toks.map(unpack)];
  const starts: number[] = [];
  let text = "";
  for (const t of tokens) {
    starts.push(text.length);
    text += t.text;
  }
  sequences.push({ tokens, starts, text, forkToken: base.length });
}

export const vocabIndex = new Map(corpus.vocab.map((w, i) => [w, i]));
