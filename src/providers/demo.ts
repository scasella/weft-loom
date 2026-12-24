import { outsideTopKBound, sortCandidates } from "../loom/math";
import type { ScoredToken, TokenCandidate } from "../loom/types";
import { type CorpusToken, DEMO_MODEL, sequences, vocabIndex } from "./demoCorpus";
import type { CheckResult, GenerateOptions, InferenceProvider, ScoreOptions } from "./types";

/*
 * A deterministic stand-in for a model server.
 *
 * On recorded prefixes it replays measured tokens and distributions. Anywhere
 * else it finds the longest recorded context matching the end of the text and
 * uses the distribution measured there (an n-gram model with back-off over the
 * recording). So it answers for any text, but off the recorded paths its numbers
 * are simulated.
 */

// Same pre-tokenization rule as the recorded model, minus its lookahead branch.
const PIECES = /'(?:s|t|re|ve|m|ll|d)|[^\r\n\p{L}\p{N}]?\p{L}+|\p{N}| ?[^\s\p{L}\p{N}]+[\r\n]*|\s*[\r\n]+|\s+/giu;

interface Piece {
  text: string;
  v: number;
}

export function demoTokenize(text: string): Piece[] {
  const out: Piece[] = [];
  for (const [chunk] of text.matchAll(PIECES)) {
    const whole = vocabIndex.get(chunk);
    if (whole !== undefined) {
      out.push({ text: chunk, v: whole });
      continue;
    }
    // Unknown word: known leading piece if there is a decent one, then the remainder.
    let head = Math.min(chunk.length - 1, 12);
    while (head >= 3 && !vocabIndex.has(chunk.slice(0, head))) head--;
    if (head >= 3 && !/[\udc00-\udfff]/.test(chunk[head])) {
      out.push({ text: chunk.slice(0, head), v: vocabIndex.get(chunk.slice(0, head))! }, { text: chunk.slice(head), v: vocabIndex.get(chunk.slice(head)) ?? -1 });
    } else {
      out.push({ text: chunk, v: -1 });
    }
  }
  return out;
}

interface Place {
  seq: number;
  /** token index whose distribution applies */
  at: number;
}

const MAX_ORDER = 8;
/** Places that follow a given token, for back-off lookups. Shared prefixes are indexed once. */
const followers = new Map<number, Place[]>();
sequences.forEach((s, seq) => {
  for (let at = seq === 0 ? 1 : s.forkToken + 1; at < s.tokens.length; at++) {
    const prev = s.tokens[at - 1].v;
    const list = followers.get(prev);
    if (list) list.push({ seq, at });
    else followers.set(prev, [{ seq, at }]);
  }
});

/** Overall token frequencies: the last resort after a word the recording never saw. */
const unigram: TokenCandidate[] = (() => {
  const count = new Map<string, number>();
  let n = 0;
  for (const s of sequences) for (const t of s.tokens.slice(s.forkToken)) {
    if (/^ ?[a-z,.]+$/.test(t.text)) {
      count.set(t.text, (count.get(t.text) ?? 0) + 1);
      n++;
    }
  }
  return sortCandidates([...count].map(([token, c]) => ({ token, logprob: Math.log(c / n), prob: c / n }))).slice(0, 10);
})();

function lookup(ctx: readonly number[], avoid?: Set<string>): { places: Place[]; order: number } {
  const last = ctx[ctx.length - 1];
  let best: Place[] = [];
  let order = 0;
  for (const p of followers.get(last) ?? []) {
    if (avoid?.has(`${p.seq}:${p.at}`)) continue;
    const toks = sequences[p.seq].tokens;
    let m = 1;
    while (m < MAX_ORDER && m < ctx.length && p.at - 1 - m >= 0 && toks[p.at - 1 - m].v === ctx[ctx.length - 1 - m]) m++;
    if (m > order) {
      best = [p];
      order = m;
    } else if (m === order) best.push(p);
  }
  return { places: best, order };
}

/** Recorded sequences whose text continues `prefix` exactly at a token boundary. */
function recorded(prefix: string): Place[] {
  const out: Place[] = [];
  const seen = new Set<CorpusToken>();
  sequences.forEach((s, seq) => {
    if (s.text.length <= prefix.length || !s.text.startsWith(prefix)) return;
    let lo = 0;
    let hi = s.starts.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (s.starts[mid] < prefix.length) lo = mid + 1;
      else hi = mid;
    }
    if (s.starts[lo] !== prefix.length || seen.has(s.tokens[lo])) return;
    seen.add(s.tokens[lo]);
    out.push({ seq, at: lo });
  });
  return out;
}

function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(s: string): number {
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
  return h >>> 0;
}

function sample(topK: TokenCandidate[], temperature: number, minP: number, rand: () => number): TokenCandidate {
  if (temperature <= 0.01) return topK[0];
  const floor = topK[0].prob * Math.max(minP, 0.02);
  const pool = topK.filter((c) => c.prob >= floor);
  const w = pool.map((c) => Math.exp(c.logprob / temperature));
  let r = rand() * w.reduce((a, b) => a + b, 0);
  for (let i = 0; i < pool.length; i++) if ((r -= w[i]) <= 0) return pool[i];
  return pool[0];
}

const strip = ({ v: _v, ...t }: CorpusToken): ScoredToken => t;

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => {
      clearTimeout(id);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const id = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

export class DemoProvider implements InferenceProvider {
  readonly id = "demo";
  readonly label = "Demo";
  readonly model = DEMO_MODEL;
  /** How often each prefix was continued, so asking again gives the next recorded take */
  private takes = new Map<string, number>();

  constructor(private msPerToken = 28) {}

  async check(): Promise<CheckResult> {
    return { ok: true, detail: "Built in. Replays recorded output from a real model; no server needed.", models: [] };
  }

  async *generate(prompt: string, o: GenerateOptions): AsyncGenerator<ScoredToken> {
    const take = this.takes.get(prompt) ?? 0;
    this.takes.set(prompt, take + 1);
    const rand = mulberry32((o.seed ?? 0) + hash(prompt) + take * 7919);
    const ctx = demoTokenize(prompt.slice(-400)).map((p) => p.v);
    const used = new Set<string>();

    const options = recorded(prompt);
    let place: Place | null = options.length ? options[take % options.length] : null;

    for (let n = 0; n < o.maxTokens; n++) {
      await wait(this.msPerToken * (0.6 + rand() * 0.8), o.signal);
      if (o.signal.aborted) return;
      let tok: ScoredToken;
      let v: number;
      const rec: CorpusToken | undefined = place ? sequences[place.seq].tokens[place.at] : undefined;
      if (place && rec) {
        used.add(`${place.seq}:${place.at}`);
        tok = strip(rec);
        v = rec.v;
        place = { seq: place.seq, at: place.at + 1 };
      } else {
        place = null;
        const { places } = lookup(ctx, used);
        const p = places.length ? places[Math.floor(rand() * places.length)] : null;
        if (p) used.add(`${p.seq}:${p.at}`);
        const topK = p ? sequences[p.seq].tokens[p.at].topK : unigram;
        const c = sample(topK, o.temperature, o.minP ?? 0, rand);
        tok = { text: c.token, logprob: c.logprob, topK };
        if (c.tokenId !== undefined) tok.tokenId = c.tokenId;
        v = vocabIndex.get(c.token) ?? -1;
      }
      ctx.push(v);
      yield tok;
    }
  }

  async score(text: string, o: ScoreOptions): Promise<ScoredToken[]> {
    // The recording that shares the longest prefix supplies measured scores for that stretch.
    let best = sequences[0];
    let shared = -1;
    for (const s of sequences) {
      let n = 0;
      while (n < s.tokens.length && text.startsWith(s.tokens[n].text, s.starts[n])) n++;
      if (n > shared) {
        best = s;
        shared = n;
      }
    }
    const pieces: Piece[] = best.tokens.slice(0, shared);
    const head = shared ? best.starts[shared - 1] + best.tokens[shared - 1].text.length : 0;
    // Back off one token: an edit inside a word can turn a shared prefix into a different word.
    if (shared > 0 && head < text.length && /^\p{L}/u.test(text.slice(head))) {
      pieces.pop();
      shared--;
    }
    pieces.push(...demoTokenize(text.slice(shared < best.tokens.length ? best.starts[shared] : head)));

    const out: ScoredToken[] = [];
    const ctx: number[] = [];
    const total = pieces.length;
    for (let i = 0; i < total; i++) {
      const { text: t, v } = pieces[i];
      if (i < shared) out.push(strip(best.tokens[i]));
      else if (i === 0) out.push({ text: t, logprob: 0, topK: [], scored: false });
      else {
        const { places, order } = lookup(ctx);
        // Prefer a place where this very word followed; otherwise any equally good match.
        const p = places.find((q) => sequences[q.seq].tokens[q.at].topK.some((c) => c.token === t)) ?? places[0];
        const topK = p && (order > 1 || v >= 0) ? sequences[p.seq].tokens[p.at].topK : unigram;
        const hit = topK.find((c) => c.token === t);
        const tok: ScoredToken = { text: t, logprob: hit?.logprob ?? outsideTopKBound(topK), topK };
        if (hit?.tokenId !== undefined) tok.tokenId = hit.tokenId;
        if (!hit) tok.logprobIsBound = true;
        out.push(tok);
      }
      ctx.push(v);
      if (i % 40 === 39) {
        o.onProgress?.(i + 1, total);
        await wait(12, o.signal);
        if (o.signal.aborted) throw new DOMException("Aborted", "AbortError");
      }
    }
    return out;
  }
}
