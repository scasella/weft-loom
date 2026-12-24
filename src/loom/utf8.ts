import type { ScoredToken } from "./types";

const REPLACEMENT = "\uFFFD";

/** How many bytes at the end of `bytes` belong to a character that is still incomplete. */
export function incompleteTailLength(bytes: readonly number[]): number {
  for (let back = 1; back <= Math.min(3, bytes.length); back++) {
    const b = bytes[bytes.length - back];
    if ((b & 0xc0) === 0x80) continue; // continuation byte, keep looking for the lead
    const need = b >= 0xf0 && b < 0xf8 ? 4 : b >= 0xe0 && b < 0xf0 ? 3 : b >= 0xc0 && b < 0xe0 ? 2 : 1;
    return need > back ? back : 0;
  }
  return 0;
}

/**
 * Turns byte-level tokens into tokens whose text is always whole characters.
 *
 * Policy: when a character is split over several tokens, they merge into ONE
 * token. Its text is the completed character(s), its logprob is the sum (joint
 * probability), and its top-K is the first fragment's, because that is where
 * the model made the choice. This avoids zero-width or half-character spans.
 */
export class Utf8TokenAssembler {
  private held: ScoredToken | null = null;
  private bytes: number[] = [];
  private decoder = new TextDecoder("utf-8", { ignoreBOM: true });

  push(tok: ScoredToken): ScoredToken[] {
    const partialWithoutBytes = !tok.bytes && tok.text.endsWith(REPLACEMENT);
    if (!this.held) {
      if (tok.bytes ? incompleteTailLength(tok.bytes) === 0 : !partialWithoutBytes && tok.text !== "") {
        const text = tok.bytes ? this.decoder.decode(new Uint8Array(tok.bytes)) : tok.text;
        return text ? [{ ...tok, text }] : [];
      }
      if (!tok.bytes && tok.text === "") {
        // No text yet: a server that withholds split characters until they are complete.
        this.held = { ...tok, bytes: undefined };
        return [];
      }
      this.held = { ...tok };
      this.bytes = tok.bytes ? [...tok.bytes] : [];
      return [];
    }

    const held = this.held;
    const merged: ScoredToken = {
      ...held,
      logprob: held.logprob + tok.logprob,
      logprobIsBound: held.logprobIsBound || tok.logprobIsBound || undefined,
      scored: held.scored === false || tok.scored === false ? false : held.scored,
    };
    delete merged.tokenId; // no single id describes the merged token

    if (tok.bytes) {
      this.bytes.push(...tok.bytes);
      if (incompleteTailLength(this.bytes) > 0) {
        this.held = merged;
        return [];
      }
      const text = this.decoder.decode(new Uint8Array(this.bytes));
      this.reset();
      return [{ ...merged, text, bytes: undefined }];
    }

    if (tok.text === "" || partialWithoutBytes) {
      this.held = { ...merged, text: held.text + tok.text };
      return [];
    }
    this.reset();
    // Without bytes the server's completed text replaces the placeholders seen so far.
    const text = held.text.replaceAll(REPLACEMENT, "") + tok.text;
    return [{ ...merged, text, bytes: undefined }];
  }

  /** End of stream: a character that never completed is shown as the server would show it. */
  flush(): ScoredToken[] {
    const held = this.held;
    if (!held) return [];
    const text = this.bytes.length ? this.decoder.decode(new Uint8Array(this.bytes)) : held.text;
    this.reset();
    return text ? [{ ...held, text, bytes: undefined }] : [];
  }

  private reset() {
    this.held = null;
    this.bytes = [];
  }
}

export function assembleAll(tokens: Iterable<ScoredToken>): ScoredToken[] {
  const asm = new Utf8TokenAssembler();
  const out: ScoredToken[] = [];
  for (const t of tokens) out.push(...asm.push(t));
  out.push(...asm.flush());
  return out;
}
