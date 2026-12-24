import { candidate, outsideTopKBound, sortCandidates } from "../loom/math";
import type { ScoredToken, TokenCandidate } from "../loom/types";
import { Utf8TokenAssembler } from "../loom/utf8";

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Json) : null);
const arr = (v: unknown): unknown[] | null => (Array.isArray(v) ? v : null);
const num = (v: unknown): number | undefined => (typeof v === "number" ? v : undefined);
const str = (v: unknown): string | undefined => (typeof v === "string" ? v : undefined);

const decode = (bytes: number[]) => new TextDecoder("utf-8", { ignoreBOM: true }).decode(new Uint8Array(bytes));

/** OpenAI and vLLM spell undecodable tokens as the literal text `bytes:\xe2\x80`. */
export function parseBytesLiteral(token: string): number[] | undefined {
  if (!/^bytes:(\\x[0-9a-fA-F]{2})+$/.test(token)) return undefined;
  return [...token.matchAll(/\\x([0-9a-fA-F]{2})/g)].map((m) => parseInt(m[1], 16));
}

// GPT-2 style vocabularies store bytes as printable stand-ins ("Ġ" is a space).
let gpt2: Map<string, number> | null = null;
function gpt2Bytes(): Map<string, number> {
  if (gpt2) return gpt2;
  gpt2 = new Map();
  let extra = 0;
  for (let b = 0; b < 256; b++) {
    const printable = (b >= 33 && b <= 126) || (b >= 161 && b <= 172) || (b >= 174 && b <= 255);
    gpt2.set(String.fromCodePoint(printable ? b : 256 + extra++), b);
  }
  return gpt2;
}

/** Decode a raw vocabulary piece, as mlx_lm.server reports them, into readable text. */
export function decodeVocabPiece(piece: string): string {
  if (piece.includes("\u2581")) return piece.replaceAll("\u2581", " "); // SentencePiece
  const byteToken = /^<0x([0-9A-Fa-f]{2})>$/.exec(piece);
  if (byteToken) return decode([parseInt(byteToken[1], 16)]);
  const bytes = vocabPieceBytes(piece);
  return bytes ? decode(bytes) : piece; // not byte-encoded: added tokens and the like
}

/** The bytes behind a GPT-2 style piece, or undefined if it is not spelled that way. */
export function vocabPieceBytes(piece: string): number[] | undefined {
  const table = gpt2Bytes();
  const bytes = [...piece].map((ch) => table.get(ch));
  return bytes.includes(undefined) ? undefined : (bytes as number[]);
}

function readCandidate(v: unknown): TokenCandidate | null {
  const o = obj(v);
  if (!o) return null;
  const token = str(o.token) ?? str(o.tok_str) ?? str(o.content);
  if (token === undefined) return null;
  const p = num(o.prob);
  const lp = num(o.logprob) ?? (p !== undefined ? Math.log(p) : undefined);
  return lp === undefined ? null : candidate(token, lp, num(o.id));
}

const candidates = (v: unknown): TokenCandidate[] =>
  sortCandidates((arr(v) ?? []).map(readCandidate).filter((c): c is TokenCandidate => c !== null));

/** One entry of `logprobs.content` or of llama.cpp's `completion_probabilities`. */
function readStructured(v: unknown): ScoredToken | null {
  const o = obj(v);
  if (!o) return null;
  const topK = candidates(o.top_logprobs ?? o.top_probs ?? o.probs);
  const text = str(o.token) ?? str(o.content);
  if (text === undefined) return null;
  const id = num(o.id);
  let logprob = num(o.logprob) ?? (num(o.prob) !== undefined ? Math.log(num(o.prob)!) : undefined);
  let bound = false;
  if (logprob === undefined) {
    // Older llama.cpp lists only the candidates.
    const hit = topK.find((c) => (id !== undefined && c.tokenId !== undefined ? c.tokenId === id : c.token === text));
    logprob = hit?.logprob ?? outsideTopKBound(topK);
    bound = !hit;
  }
  const tok: ScoredToken = { text, logprob: candidate("", logprob).logprob, topK };
  if (id !== undefined) tok.tokenId = id;
  const bytes = arr(o.bytes) as number[] | null;
  if (bytes?.length) tok.bytes = bytes;
  if (bound) tok.logprobIsBound = true;
  return tok;
}

/** OpenAI legacy completions: parallel arrays, with top_logprobs as { token: logprob } maps. */
function readLegacy(lp: Json): ScoredToken[] {
  const tokens = arr(lp.tokens) ?? [];
  const logprobs = arr(lp.token_logprobs) ?? [];
  const tops = arr(lp.top_logprobs) ?? [];
  return tokens.map((t, i) => {
    const raw = String(t);
    const top = obj(tops[i]);
    const topK = top
      ? sortCandidates(Object.entries(top).map(([k, v]) => {
          const b = parseBytesLiteral(k);
          return candidate(b ? decode(b) : k, Number(v));
        }))
      : [];
    const bytes = parseBytesLiteral(raw);
    const own = num(logprobs[i]);
    const tok: ScoredToken = { text: bytes ? decode(bytes) : raw, logprob: own === undefined ? 0 : candidate("", own).logprob, topK };
    if (bytes) tok.bytes = bytes;
    // The first echoed token has a null logprob: nothing precedes it.
    if (own === undefined) tok.scored = false;
    return tok;
  });
}

/**
 * Read whichever logprob shape a response choice (or llama.cpp's native
 * response) carries. Returns [] when it carries none.
 */
export function normalizeLogprobs(source: unknown): ScoredToken[] {
  const o = obj(source);
  if (!o) return [];
  const native = arr(o.completion_probabilities);
  if (native) return native.map(readStructured).filter((t): t is ScoredToken => t !== null);
  const lp = obj(o.logprobs);
  if (!lp) return [];
  const content = arr(lp.content);
  if (content) return content.map(readStructured).filter((t): t is ScoredToken => t !== null);
  if (arr(lp.tokens)) return readLegacy(lp);
  return [];
}

/** The text a streamed or complete choice adds, for completions, chat and llama.cpp's native API. */
export function choiceText(choice: Json): string {
  const delta = obj(choice.delta) ?? obj(choice.message);
  return str(choice.text) ?? str(delta?.content) ?? str(choice.content) ?? "";
}

/**
 * Reconciles a chunk's text with its token list. The two can disagree:
 * llama-server holds back split characters and then sends the whole character
 * with only the last fragment's bytes. The text is what the user will see, so
 * when they disagree the text wins and the tokens merge into one.
 */
export class ChunkAligner {
  private asm = new Utf8TokenAssembler();
  private pending: ScoredToken | null = null;

  push(text: string, tokens: ScoredToken[]): ScoredToken[] {
    if (!tokens.length) return text ? [...this.flush(), { text, logprob: 0, topK: [], scored: false }] : [];
    const out = tokens.flatMap((t) => this.asm.push(t));
    if (out.map((t) => t.text).join("") === text) {
      for (const t of tokens) this.pending = join(this.pending, t);
      if (text) this.pending = null;
      return out;
    }
    for (const t of tokens) this.pending = join(this.pending, t);
    this.asm = new Utf8TokenAssembler();
    if (!text) return [];
    const merged = { ...this.pending!, text };
    this.pending = null;
    return [merged];
  }

  flush(): ScoredToken[] {
    this.pending = null;
    return this.asm.flush();
  }
}

function join(a: ScoredToken | null, b: ScoredToken): ScoredToken {
  if (!a) return { ...b, bytes: undefined };
  const { tokenId: _id, ...rest } = a;
  return { ...rest, logprob: a.logprob + b.logprob };
}

