import { outsideTopKBound } from "../loom/math";
import type { ScoredToken, TokenSpan } from "../loom/types";
import { assembleAll } from "../loom/utf8";
import { type Connection, errorText, json, request, sse } from "./http";
import { generateMlx } from "./mlx";
import { ChunkAligner, choiceText, normalizeLogprobs } from "./normalize";
import { type CheckResult, type GenerateOptions, type InferenceProvider, ProviderError, RescoreUnsupportedError, type ScoreOptions } from "./types";

export type ServerKind = "llama" | "mlx" | "vllm" | "custom";

export interface ServerConfig extends Connection {
  kind: ServerKind;
  model: string;
  mode: "completions" | "chat";
  /** Chat mode: the instruction placed before the document */
  chatInstruction: string;
}

export const PRESETS: Record<ServerKind, { label: string; baseUrl: string }> = {
  llama: { label: "llama-server", baseUrl: "http://127.0.0.1:8080/v1" },
  mlx: { label: "mlx_lm.server", baseUrl: "http://127.0.0.1:8080/v1" },
  vllm: { label: "vLLM", baseUrl: "http://127.0.0.1:8000/v1" },
  custom: { label: "Custom URL", baseUrl: "https://api.openai.com/v1" },
};

const EXACT_MATCH_PROBS = 5000;

export class OpenAICompatibleProvider implements InferenceProvider {
  readonly id: string;
  readonly label: string;
  private base: string;

  constructor(private cfg: ServerConfig) {
    this.id = cfg.kind;
    this.label = PRESETS[cfg.kind].label;
    this.base = cfg.baseUrl.replace(/\/+$/, "");
  }

  get model() {
    return this.cfg.model || this.label;
  }

  private url(path: string) {
    return this.base + path;
  }
  /** llama-server's own endpoints live beside /v1 */
  private nativeUrl(path: string) {
    return this.base.replace(/\/v1$/, "") + path;
  }

  async check(signal: AbortSignal): Promise<CheckResult> {
    try {
      const r = await json(this.cfg, this.url("/models"), { signal });
      const models = ((r.data ?? []) as { id?: string }[]).map((m) => m.id).filter((m): m is string => !!m);
      return { ok: true, detail: models.length ? `Connected. ${models.length} model${models.length > 1 ? "s" : ""} available.` : "Connected.", models };
    } catch (e) {
      return { ok: false, detail: (e as Error).message, models: [] };
    }
  }

  /** mlx only: token spellings learned so far, by id */
  private readonly spellings = new Map<number, string>();

  generate(prompt: string, o: GenerateOptions): AsyncIterable<ScoredToken> {
    // mlx_lm.server leaves logprobs out of its streams, so it has its own path.
    return this.cfg.kind === "mlx" && this.cfg.mode === "completions" ? generateMlx(this.cfg, this.url("/completions"), this.cfg.model, this.spellings, prompt, o) : this.stream(prompt, o);
  }

  private body(prompt: string, o: GenerateOptions, k: number): Record<string, unknown> {
    const b: Record<string, unknown> = { max_tokens: o.maxTokens, temperature: o.temperature, top_p: o.topP, stream: true };
    if (this.cfg.model) b.model = this.cfg.model;
    if (o.minP) b.min_p = o.minP;
    if (o.seed !== undefined) b.seed = o.seed;
    if (this.cfg.kind === "llama") b.cache_prompt = true;
    if (this.cfg.mode === "chat") {
      b.messages = [
        ...(this.cfg.chatInstruction ? [{ role: "user", content: this.cfg.chatInstruction }] : []),
        { role: "assistant", content: prompt },
      ];
      b.logprobs = true;
      b.top_logprobs = k;
      if (this.cfg.kind === "vllm") Object.assign(b, { add_generation_prompt: false, continue_final_message: true });
    } else {
      b.prompt = prompt;
      b.logprobs = k;
    }
    return b;
  }

  private async *stream(prompt: string, o: GenerateOptions): AsyncGenerator<ScoredToken> {
    const path = this.url(this.cfg.mode === "chat" ? "/chat/completions" : "/completions");
    const k = Math.min(20, o.topLogprobs);
    let res = await request(this.cfg, path, { body: this.body(prompt, o, k), signal: o.signal });
    if (res.status === 400 && k > 5) {
      const why = await errorText(res);
      if (!/logprob/i.test(why)) throw new ProviderError(why);
      res = await request(this.cfg, path, { body: this.body(prompt, o, 5), signal: o.signal }); // OpenAI's completions limit
    }
    if (!res.ok) throw new ProviderError(`${this.label} returned ${res.status}: ${await errorText(res)}`);
    const align = new ChunkAligner();
    for await (const event of sse(res)) {
      const choice = event.choices?.[0] ?? (event.completion_probabilities || event.content !== undefined ? event : null);
      if (!choice) continue;
      yield* align.push(choiceText(choice), normalizeLogprobs(choice));
    }
    yield* align.flush();
  }

  // --- teacher-forced scoring --------------------------------------------------

  async score(text: string, o: ScoreOptions): Promise<ScoredToken[]> {
    if (this.cfg.mode === "chat") throw new RescoreUnsupportedError("Chat endpoints do not return prompt logprobs. Switch this connection to Completions mode to rescore.");
    if (this.cfg.kind === "mlx") {
      throw new RescoreUnsupportedError("mlx_lm.server has no way to return prompt logprobs, and no flag enables them. To rescore edits, connect llama-server (Weft scores it step by step) or vLLM.");
    }
    return this.cfg.kind === "llama" ? this.scoreByStepping(text, o) : this.scoreByEcho(text, o);
  }

  private async scoreByEcho(text: string, o: ScoreOptions): Promise<ScoredToken[]> {
    const advice = "Rescoring needs a /v1/completions server that supports echo with logprobs, such as vLLM. For llama-server, choose its preset: Weft then scores step by step.";
    const body: Record<string, unknown> = { prompt: text, echo: true, max_tokens: 0, logprobs: Math.min(20, o.topLogprobs), temperature: 0 };
    if (this.cfg.model) body.model = this.cfg.model;
    let res = await request(this.cfg, this.url("/completions"), { body, signal: o.signal });
    if (res.status === 400 && /logprobs?\b.*\b5\b/i.test(await res.clone().text())) {
      res = await request(this.cfg, this.url("/completions"), { body: { ...body, logprobs: 5 }, signal: o.signal });
    }
    if (res.status >= 500 || res.status === 401 || res.status === 403) throw new ProviderError(`${this.label} returned ${res.status}: ${await errorText(res)}`);
    if (!res.ok) throw new RescoreUnsupportedError(`This server rejected prompt logprobs (${await errorText(res)}). ${advice}`);
    const r = await res.json();
    const tokens = assembleAll(normalizeLogprobs(r.choices?.[0]));
    return verifyEcho(text, tokens, advice);
  }

  /**
   * llama-server ignores or rejects echo, but it can tokenize and it reports the
   * distribution after any prompt. So walk the text one position at a time; its
   * prompt cache means each step evaluates a single new token.
   */
  private async scoreByStepping(text: string, o: ScoreOptions): Promise<ScoredToken[]> {
    const tokenize = async (add_special: boolean) =>
      (await json(this.cfg, this.nativeUrl("/tokenize"), { body: { content: text, with_pieces: true, add_special }, signal: o.signal })).tokens as { id: number; piece: string | number[] }[];
    const [pieces, full] = await Promise.all([tokenize(false), tokenize(true)]);
    // Models such as Llama 3 expect a BOS token. String prompts get one automatically; token prompts do not.
    const lead = full.length > pieces.length && full.at(-1)?.id === pieces.at(-1)?.id ? full.slice(0, full.length - pieces.length).map((p) => p.id) : [];
    const enc = new TextEncoder();
    const known = new Map<number, TokenSpan>(o.known.map((s) => [s.start, s]));
    const out: ScoredToken[] = [];
    const dec = new TextDecoder("utf-8", { ignoreBOM: true });
    let at = 0;
    for (let i = 0; i < pieces.length; i++) {
      const { id, piece } = pieces[i];
      const bytes = typeof piece === "string" ? [...enc.encode(piece)] : piece;
      const start = at;
      at += dec.decode(new Uint8Array(bytes), { stream: true }).length;
      const have = known.get(start);
      if (i === 0 && !lead.length) {
        out.push({ text: "", bytes, tokenId: id, logprob: 0, topK: [], scored: false });
      } else if (typeof piece === "string" && have?.text === piece) {
        // Its whole prefix is unchanged, so the cached score is still exact.
        out.push({ text: piece, bytes, tokenId: id, logprob: have.chosenLogprob, topK: have.topK, ...(have.chosenIsBound ? { logprobIsBound: true } : {}) });
      } else {
        out.push(await this.scoreOne([...lead, ...pieces.slice(0, i).map((p) => p.id)], id, bytes, o));
      }
      o.onProgress?.(i + 1, pieces.length);
    }
    return verifyEcho(text, assembleAll(out), "The server's tokenizer changed the text, so scores would not line up.");
  }

  private async scoreOne(prefix: number[], id: number, bytes: number[], o: ScoreOptions): Promise<ScoredToken> {
    const ask = async (n: number) => {
      const r = await json(this.cfg, this.nativeUrl("/completion"), {
        body: { prompt: prefix, n_predict: 1, n_probs: n, cache_prompt: true, temperature: 0 },
        signal: o.signal,
      });
      return normalizeLogprobs(r)[0]?.topK ?? [];
    };
    const topK = await ask(o.topLogprobs);
    if (!topK.length) throw new RescoreUnsupportedError("This llama-server did not return token probabilities (n_probs). Update llama.cpp and try again.");
    let hit = topK.find((c) => c.tokenId === id);
    // A surprising token is the interesting case, so look further down for its real probability.
    hit ??= (await ask(EXACT_MATCH_PROBS)).find((c) => c.tokenId === id);
    return { text: "", bytes, tokenId: id, logprob: hit?.logprob ?? outsideTopKBound(topK), topK, ...(hit ? {} : { logprobIsBound: true }) };
  }
}

/**
 * Some servers accept echo and silently generate a new token instead (llama-server
 * build 13368 does). Trust a response only if its tokens spell the text we sent.
 */
export function verifyEcho(text: string, tokens: ScoredToken[], advice: string): ScoredToken[] {
  const joined = tokens.map((t) => t.text).join("");
  if (joined === text && tokens.length) return tokens;
  if (tokens.length && joined.startsWith(text)) {
    // max_tokens: 0 was treated as 1: drop what was generated past the prompt.
    let n = 0;
    let len = 0;
    while (len < text.length) len += tokens[n++].text.length;
    if (len === text.length) return tokens.slice(0, n);
  }
  if (tokens.length > 1 && text.endsWith(joined) && text.length - joined.length < 64) {
    // The server left out the first token(s) because they have no score.
    return [{ text: text.slice(0, text.length - joined.length), logprob: 0, topK: [], scored: false }, ...tokens];
  }
  throw new RescoreUnsupportedError(`This server did not return logprobs for the prompt. ${advice}`);
}
