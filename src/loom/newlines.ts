import type { ScoredToken, TextRange } from "./types";

/*
 * A <textarea> (and CodeMirror) reports CRLF and lone CR as a single LF, so a
 * document holding "\r" would disagree with the surface about every later offset.
 * Weft therefore stores LF only, converting wherever text enters: paste is done
 * by the browser, model output by TokenNewlines, and files by normalizeSpanned.
 */
export const toLF = (s: string): string => (s.includes("\r") ? s.replace(/\r\n?/g, "\n") : s);

/** Streaming CR/LF conversion that also handles "\r" and "\n" arriving in different tokens. */
export class TokenNewlines {
  private afterCR = false;
  convert(text: string): string {
    if (!text) return text;
    let t = text;
    if (this.afterCR && t[0] === "\n") t = t.slice(1);
    this.afterCR = text.endsWith("\r");
    return toLF(t);
  }
}

/** Apply TokenNewlines to a live stream, dropping tokens that vanish. */
export async function* lfStream(source: AsyncIterable<ScoredToken>): AsyncGenerator<ScoredToken> {
  const lf = new TokenNewlines();
  for await (const tok of source) {
    const text = lf.convert(tok.text);
    if (text) yield text === tok.text ? tok : { ...tok, text };
  }
}

/** Convert text plus offsets into it. */
export function normalizeOffsets(text: string): { text: string; map: (offset: number) => number } {
  if (!text.includes("\r")) return { text, map: (o) => o };
  const removed: number[] = [];
  for (let i = text.indexOf("\r\n"); i >= 0; i = text.indexOf("\r\n", i + 2)) removed.push(i);
  return {
    text: toLF(text),
    map: (o) => {
      let lo = 0;
      let hi = removed.length;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        if (removed[mid] < o) lo = mid + 1;
        else hi = mid;
      }
      return o - lo;
    },
  };
}

export function mapRanges(ranges: TextRange[], map: (o: number) => number): TextRange[] {
  return ranges.map((r) => ({ start: map(r.start), end: map(r.end) })).filter((r) => r.end > r.start);
}
