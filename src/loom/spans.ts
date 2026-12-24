import { distributionStats, sortCandidates } from "./math";
import type { ScoredToken, TextRange, TokenSource, TokenSpan } from "./types";

/** Index of the span containing `offset` (start <= offset < end), or -1. O(log N). */
export function findSpanIndex(spans: readonly TokenSpan[], offset: number): number {
  let lo = 0;
  let hi = spans.length - 1;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const s = spans[mid];
    if (offset < s.start) hi = mid - 1;
    else if (offset >= s.end) lo = mid + 1;
    else return mid;
  }
  return -1;
}

/** Number of leading spans with end <= offset. O(log N). */
export function countSpansEndingBy(spans: readonly TokenSpan[], offset: number): number {
  let lo = 0;
  let hi = spans.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (spans[mid].end <= offset) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** The token at a text caret: the one after it, or the one before it at the end of scored text. */
export function spanAtCaret(spans: readonly TokenSpan[], caret: number): TokenSpan | null {
  const i = findSpanIndex(spans, caret);
  if (i >= 0) return spans[i];
  const j = caret > 0 ? findSpanIndex(spans, caret - 1) : -1;
  return j >= 0 ? spans[j] : null;
}

const isHigh = (c: number) => c >= 0xd800 && c <= 0xdbff;
const isLow = (c: number) => c >= 0xdc00 && c <= 0xdfff;

/** Pull an offset back so it never lands between the two halves of a surrogate pair. */
export function snapToCodePoint(text: string, offset: number): number {
  const o = Math.max(0, Math.min(offset, text.length));
  return o > 0 && o < text.length && isLow(text.charCodeAt(o)) && isHigh(text.charCodeAt(o - 1)) ? o - 1 : o;
}

export function commonPrefixLength(a: string, b: string): number {
  const n = Math.min(a.length, b.length);
  let i = 0;
  // Compare in blocks first: this runs on every keystroke over the whole document.
  while (i + 1024 <= n && a.slice(i, i + 1024) === b.slice(i, i + 1024)) i += 1024;
  while (i < n && a.charCodeAt(i) === b.charCodeAt(i)) i++;
  return Math.min(snapToCodePoint(a, i), snapToCodePoint(b, i));
}

/** Where two texts part, moved back to the start of that word, so that nobody is shown half of one. */
export function partingWord(a: string, b: string): number {
  const at = commonPrefixLength(a, b);
  const inWord = (s: string, i: number) => /[\p{L}\p{N}'\u2019]/u.test(s[i] ?? "");
  if (!inWord(a, at) && !inWord(b, at)) return at;
  let i = at;
  while (i > 0 && inWord(a, i - 1)) i--;
  // Scripts without spaces run on for whole lines.
  return at - i > 40 ? at : i;
}

export interface TextEdit {
  /** first changed offset */
  start: number;
  /** end of the replaced range in the old text */
  oldEnd: number;
  /** end of the inserted range in the new text */
  newEnd: number;
}

/**
 * Smallest single replacement turning `before` into `after`. Derived from the
 * text, never from the selection, so paste, IME, undo and drag all work.
 */
export function diffText(before: string, after: string): TextEdit {
  const start = commonPrefixLength(before, after);
  let oldEnd = before.length;
  let newEnd = after.length;
  while (oldEnd > start && newEnd > start && before.charCodeAt(oldEnd - 1) === after.charCodeAt(newEnd - 1)) {
    oldEnd--;
    newEnd--;
  }
  // Do not let the shared suffix begin with the low half of a pair.
  if (oldEnd < before.length && isLow(before.charCodeAt(oldEnd)) && oldEnd > 0 && isHigh(before.charCodeAt(oldEnd - 1))) {
    oldEnd++;
    newEnd++;
  }
  return { start, oldEnd, newEnd };
}

/** Keep only spans that end at or before the edit. The straddling span and all later ones drop. */
export function invalidateFrom(spans: TokenSpan[], offset: number): TokenSpan[] {
  const n = countSpansEndingBy(spans, offset);
  return n === spans.length ? spans : spans.slice(0, n);
}

export function scoredUntil(spans: readonly TokenSpan[]): number {
  return spans.length ? spans[spans.length - 1].end : 0;
}

export function makeSpan(tok: ScoredToken, index: number, start: number, source: TokenSource): TokenSpan {
  const topK = sortCandidates(tok.topK);
  const { entropy, residual, margin } = distributionStats(topK);
  const span: TokenSpan = {
    index,
    start,
    end: start + tok.text.length,
    text: tok.text,
    chosenLogprob: tok.logprob,
    chosenProb: Math.exp(tok.logprob),
    entropy,
    residual,
    top1Top2Margin: margin,
    source,
    topK,
  };
  if (tok.tokenId !== undefined) span.tokenId = tok.tokenId;
  if (tok.logprobIsBound) span.chosenIsBound = true;
  return span;
}

/** Throws if any span disagrees with the text it claims to cover. */
export function assertAligned(text: string, spans: readonly TokenSpan[], scoredUntilOffset?: number): void {
  let prevEnd = 0;
  spans.forEach((s, i) => {
    if (s.index !== i) throw new Error(`span ${i} has index ${s.index}`);
    if (s.start < prevEnd || s.end <= s.start) throw new Error(`span ${i} is empty, unsorted or overlapping`);
    if (text.slice(s.start, s.end) !== s.text) {
      throw new Error(`span ${i} text ${JSON.stringify(s.text)} != document ${JSON.stringify(text.slice(s.start, s.end))}`);
    }
    prevEnd = s.end;
  });
  if (scoredUntilOffset !== undefined && scoredUntilOffset !== prevEnd) {
    throw new Error(`scoredUntilOffset ${scoredUntilOffset} != last span end ${prevEnd}`);
  }
}

// --- human ranges -----------------------------------------------------------

function normalizeRanges(ranges: TextRange[]): TextRange[] {
  const out: TextRange[] = [];
  for (const r of [...ranges].sort((a, b) => a.start - b.start)) {
    if (r.end <= r.start) continue;
    const last = out[out.length - 1];
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end);
    else out.push({ ...r });
  }
  return out;
}


/** Carry human-written ranges through an edit and mark the inserted text as human. */
export function editRanges(ranges: TextRange[], edit: TextEdit): TextRange[] {
  const shift = edit.newEnd - edit.oldEnd;
  const out: TextRange[] = [{ start: edit.start, end: edit.newEnd }];
  for (const r of ranges) {
    if (r.start < edit.start) out.push({ start: r.start, end: Math.min(r.end, edit.start) });
    if (r.end > edit.oldEnd) out.push({ start: Math.max(r.start, edit.oldEnd) + shift, end: r.end + shift });
  }
  return normalizeRanges(out);
}

export function clipRanges(ranges: TextRange[], end: number): TextRange[] {
  return ranges.filter((r) => r.start < end).map((r) => ({ start: r.start, end: Math.min(r.end, end) }));
}

export function overlapsRange(ranges: readonly TextRange[], start: number, end: number): boolean {
  let lo = 0;
  let hi = ranges.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if (ranges[mid].end <= start) lo = mid + 1;
    else hi = mid;
  }
  return lo < ranges.length && ranges[lo].start < end;
}
