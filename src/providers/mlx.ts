import { candidate, sortCandidates } from "../loom/math";
import type { ScoredToken } from "../loom/types";
import { type Connection, json } from "./http";
import { decodeVocabPiece } from "./normalize";
import { type GenerateOptions, ProviderError } from "./types";

/**
 * Generation for mlx_lm.server, which needs its own path. Seen on a live 0.31.2 server:
 *  - streams carry no logprobs, so requests are non-streaming;
 *  - top_logprobs may not exceed 11, and candidates are unsorted raw vocabulary pieces ("\u0120the");
 *  - with top_logprobs, an entry's own id is the first candidate, NOT the token sampled.
 *    Without top_logprobs the entry holds the sampled id and its exact logprob;
 *  - the leading space of every response is trimmed;
 *  - a prompt that exactly matches a cached run fails: the connection drops if the request
 *    has a seed, and hangs if it does not. Prompt + everything generated is what gets cached,
 *    so simply continuing from a response is the failing case.
 *
 * So Weft draws a short run twice with one seed, once for ids and scores and once for the
 * candidates, and asks for one token more than it uses so the next prompt is never an exact match.
 */
export async function* generateMlx(conn: Connection, url: string, model: string | undefined, spellings: Map<number, string>, prompt: string, o: GenerateOptions): AsyncGenerator<ScoredToken> {
  const post = async (body: Record<string, unknown>) => {
    const c = (await json(conn, url, { body: { logprobs: true, stream: false, ...(model ? { model } : {}), ...body }, signal: o.signal })).choices?.[0] ?? {};
    return { text: (c.text ?? "") as string, stopped: c.finish_reason === "stop", content: (c.logprobs?.content ?? []) as any[] };
  };

  /** Does this token start with a space? Force it twice: only the first copy is trimmed. */
  const learn = async (id: number) => {
    const { text } = await post({ prompt: ".", max_tokens: 2, temperature: 0, seed: 0, logit_bias: { [id]: 1000 } });
    const half = text.slice(0, (text.length - 1) / 2);
    spellings.set(id, text === `${half} ${half}` ? ` ${half}` : text.slice(0, text.length / 2));
  };

  const seed = o.seed ?? Math.floor(Math.random() * 2 ** 30);
  let text = prompt;
  let done = 0;
  let run = 4; // short first, so something shows quickly
  for (let round = 0; done < o.maxTokens && !o.signal.aborted; round++) {
    const want = Math.min(run, o.maxTokens - done);
    // A fixed seed would repeat the same draw every round, so move it along.
    const draw = { prompt: text, seed: seed + round, max_tokens: want + 1, temperature: o.temperature, top_p: o.topP, min_p: o.minP ?? 0 };
    const both = () => Promise.all([post(draw), post({ ...draw, top_logprobs: Math.max(1, Math.min(10, o.topLogprobs)) })]);
    const [exact, listed] = await both().catch(async (e) => {
      if (o.signal.aborted || !(e instanceof ProviderError)) throw e;
      // Probably the exact-match failure, reached by forking onto a token drawn earlier.
      // Caching a longer prompt evicts the entry that is in the way.
      await post({ prompt: `${text} a`, max_tokens: 1, seed: 0 }).catch(() => {
        throw e;
      });
      return both();
    });

    const topK = listed.content.map((entry) =>
      sortCandidates(
        (entry.top_logprobs ?? []).map((c: { id: number; token: string; logprob: number }) => {
          const piece = decodeVocabPiece(c.token);
          spellings.set(c.id, piece);
          return candidate(piece, c.logprob, c.id);
        }),
      ),
    );
    const ids = exact.content.map((c) => c.id as number);
    for (const id of ids) if (!spellings.has(id)) await learn(id);

    // The two draws should be identical. If they ever part, lists past that point describe other text.
    let same = 0;
    while (same < exact.text.length && exact.text[same] === listed.text[same]) same++;

    let emitted = 0;
    for (const t of alignRun(ids.map((id) => spellings.get(id)!), exact.text)) {
      const spare = !exact.stopped && t.first + t.count > want;
      if (t.start > same || (spare && emitted) || t.text.includes("\uFFFD")) break;
      const tok: ScoredToken = { text: t.text, logprob: exact.content[t.first].logprob, topK: topK[t.first] ?? [] };
      if (t.count === 1) tok.tokenId = ids[t.first];
      if (!tok.topK.length) tok.scored = false;
      text += t.text;
      emitted += t.count;
      yield tok;
      if (o.signal.aborted) return;
    }
    done += emitted;
    if (exact.stopped && same === exact.text.length) return;
    if (!emitted && run >= 16) return; // nothing usable, even with room to finish a character
    run = emitted ? 8 : 16;
  }
}

export interface RunToken {
  text: string;
  /** Index of its first id, and how many ids it covers (more than one when a character was split) */
  first: number;
  count: number;
  /** Offset in the response text */
  start: number;
}

/** Cuts a response into tokens, given each token's spelling. Restores spaces the server trimmed. */
export function alignRun(pieces: readonly string[], text: string): RunToken[] {
  const out: RunToken[] = [];
  const whole = (p: string) => p !== "" && !p.includes("\uFFFD");
  let pos = 0;
  for (let i = 0; i < pieces.length && pos < text.length; ) {
    const p = pieces[i];
    const trimmed = p.startsWith(" ") ? p.slice(1) : p;
    if (whole(p) && (text.startsWith(p, pos) || text.startsWith(trimmed, pos))) {
      out.push({ text: p, first: i, count: 1, start: pos });
      pos += text.startsWith(p, pos) ? p.length : trimmed.length;
      i++;
      continue;
    }
    // Pieces of a character: they run until the next token that can be found whole.
    let j = i + 1;
    let end = text.length;
    for (; j < pieces.length; j++) {
      const at = whole(pieces[j]) ? text.indexOf(pieces[j], pos + 1) : -1;
      if (at > 0) {
        end = at;
        break;
      }
    }
    const chunk = text.slice(pos, end);
    out.push({ text: p.startsWith(" ") && !chunk.startsWith(" ") ? ` ${chunk}` : chunk, first: i, count: j - i, start: pos });
    pos = end;
    i = j;
  }
  return out;
}
