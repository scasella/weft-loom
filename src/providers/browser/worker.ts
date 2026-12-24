/*
 * Owns the model, so compiling it and reading 49,152 scores per token never
 * holds up typing. Jobs run at the same time and take turns on the GPU.
 */
import { AutoModelForCausalLM, AutoTokenizer, env, Tensor } from "@huggingface/transformers";
import ortMjs from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.mjs?url";
import ortWasm from "onnxruntime-web/ort-wasm-simd-threaded.asyncify.wasm?url";
import type { ScoredToken } from "../../loom/types";
import { vocabPieceBytes } from "../normalize";
import { CONTEXT, DTYPE } from "./models";
import type { FromWorker, ToWorker } from "./protocol";
import { logSumExp, sample, seeded, topCandidates } from "./sampling";

const port = self as unknown as { postMessage(m: FromWorker): void; onmessage: ((e: MessageEvent<ToWorker>) => void) | null };

// Serve the runtime with the page instead of from a CDN.
const wasm = env.backends.onnx.wasm as { wasmPaths: unknown; numThreads: number };
wasm.wasmPaths = { mjs: new URL(ortMjs, self.location.href).href, wasm: new URL(ortWasm, self.location.href).href };
wasm.numThreads = 1; // threads need headers that static hosts cannot send; the work is on the GPU anyway
env.useWasmCache = false;
env.allowLocalModels = false;

type Cache = Record<string, Tensor>;
interface Loaded {
  forward(ids: number[], cache: Cache | null, before: number): Promise<{ rows: Float32Array; width: number; cache: Cache }>;
  encode(text: string): number[];
  /** Real bytes of a token, or undefined for control tokens such as end-of-text */
  bytes(id: number): number[] | undefined;
  literal(id: number): string;
  spell(id: number): string;
}
let loaded: Loaded | null = null;
const cancelled = new Set<number>();

const int64 = (a: number[]) => new Tensor("int64", BigInt64Array.from(a, BigInt), [1, a.length]);
const free = (cache: Cache | null) => {
  for (const k in cache) {
    cache[k].dispose();
    delete cache[k]; // so freeing twice is harmless
  }
};

async function load(repo: string, revision: string): Promise<Loaded> {
  const files = new Map<string, { loaded: number; total: number }>();
  const progress_callback = (p: { status: string; file?: string; loaded?: number; total?: number }) => {
    if (p.status !== "progress" || !p.file) return;
    files.set(p.file, { loaded: p.loaded ?? 0, total: p.total ?? 0 });
    let sum = 0;
    for (const f of files.values()) sum += f.loaded;
    port.postMessage({ type: "progress", loaded: sum });
  };
  const [tokenizer, model] = await Promise.all([
    AutoTokenizer.from_pretrained(repo, { revision }),
    AutoModelForCausalLM.from_pretrained(repo, { revision, dtype: DTYPE, device: "webgpu", progress_callback }),
  ]);
  const vocab = (tokenizer as unknown as { _tokenizer: { id_to_token(id: number): string | undefined } })._tokenizer;
  const special = new Set(tokenizer.all_special_ids);
  const known = new Map<number, number[] | undefined>();
  const spelled = new Map<number, string>();
  const bytes = (id: number) => {
    if (!known.has(id)) known.set(id, special.has(id) ? undefined : vocabPieceBytes(vocab.id_to_token(id) ?? ""));
    return known.get(id);
  };

  // One step on the GPU at a time. First come, first served, so parallel branches alternate.
  let turn: Promise<unknown> = Promise.resolve();
  const forward: Loaded["forward"] = (ids, cache, before) => {
    const mine = turn.then(async () => {
      const out = (await model({ input_ids: int64(ids), attention_mask: int64(Array(before + ids.length).fill(1)), past_key_values: cache })) as Record<string, Tensor>;
      const next: Cache = {};
      for (const [name, t] of Object.entries(out)) if (name.startsWith("present")) next[name.replace("present", "past_key_values")] = t;
      free(cache);
      return { rows: out.logits.data as Float32Array, width: out.logits.dims[2], cache: next };
    });
    turn = mine.catch(() => {});
    return mine;
  };
  return {
    forward,
    encode: (text) => tokenizer.encode(text, { add_special_tokens: false }),
    bytes,
    literal: (id) => vocab.id_to_token(id) ?? "",
    spell: (id) => {
      let s = spelled.get(id);
      if (s === undefined) {
        const b = bytes(id);
        spelled.set(id, (s = b ? new TextDecoder("utf-8", { ignoreBOM: true }).decode(new Uint8Array(b)) : ""));
      }
      return s;
    },
  };
}

/** Feeds tokens in chunks and hands back each chunk's scores. Chunks keep the read-back near 50 MB. */
async function* prefill(m: Loaded, ids: number[], job: number) {
  let cache: Cache | null = null;
  for (let at = 0; at < ids.length; at += 256) {
    if (cancelled.has(job)) return free(cache);
    const chunk = ids.slice(at, at + 256);
    const r: Awaited<ReturnType<Loaded["forward"]>> = await m.forward(chunk, cache, at);
    cache = r.cache;
    yield { ...r, at, count: chunk.length };
  }
}

// Documents follow an end-of-text token in training, so start there: it also gives the first token a context.
const START = 0;

async function generate(m: Loaded, { job, prompt, options: o }: Extract<ToWorker, { type: "generate" }>) {
  const room = CONTEXT - Math.min(o.maxTokens, CONTEXT / 2) - 1;
  const ids = [START, ...m.encode(prompt).slice(-room)];
  const random = seeded(o.seed);
  let cache: Cache | null = null;
  let row: Float32Array | null = null;
  try {
    for await (const r of prefill(m, ids, job)) {
      cache = r.cache;
      row = r.rows.subarray((r.count - 1) * r.width, r.count * r.width);
    }
    for (let n = 0; n < o.maxTokens && row && !cancelled.has(job); n++) {
      const lse = logSumExp(row);
      const id = sample(row, lse, o, random());
      const bytes = m.bytes(id);
      if (!bytes) return; // the model ended the text
      const token: ScoredToken = { text: m.spell(id), bytes, tokenId: id, logprob: row[id] - lse, topK: topCandidates(row, lse, o.topLogprobs, m.spell) };
      port.postMessage({ type: "tokens", job, tokens: [token] });
      if (n + 1 === o.maxTokens) return;
      const r: Awaited<ReturnType<Loaded["forward"]>> = await m.forward([id], cache, ids.length + n);
      cache = r.cache;
      row = r.rows;
    }
  } finally {
    free(cache);
  }
}

async function score(m: Loaded, { job, text, topLogprobs }: Extract<ToWorker, { type: "score" }>) {
  const ids = m.encode(text);
  if (ids.length >= CONTEXT) throw new Error(`This text is ${ids.length.toLocaleString()} tokens long. The in-browser model can rescore up to ${(CONTEXT - 1).toLocaleString()}.`);
  const enc = new TextEncoder();
  let cache: Cache | null = null;
  for await (const r of prefill(m, [START, ...ids.slice(0, -1)], job)) {
    cache = r.cache;
    const tokens: ScoredToken[] = [];
    for (let i = 0; i < r.count; i++) {
      const id = ids[r.at + i];
      const row = r.rows.subarray(i * r.width, (i + 1) * r.width);
      const lse = logSumExp(row);
      tokens.push({ text: m.spell(id), bytes: m.bytes(id) ?? [...enc.encode(m.literal(id))], tokenId: id, logprob: row[id] - lse, topK: topCandidates(row, lse, topLogprobs, m.spell) });
    }
    port.postMessage({ type: "tokens", job, tokens, total: ids.length });
  }
  free(cache);
}

port.onmessage = async ({ data }) => {
  if (data.type === "cancel") return void cancelled.add(data.job);
  if (data.type === "load") {
    try {
      loaded = await load(data.repo, data.revision);
      port.postMessage({ type: "ready" });
    } catch (e) {
      port.postMessage({ type: "failed", message: (e as Error).message });
    }
    return;
  }
  try {
    if (!loaded) throw new Error("The model is not loaded.");
    await (data.type === "generate" ? generate(loaded, data) : score(loaded, data));
    port.postMessage({ type: "done", job: data.job });
  } catch (e) {
    port.postMessage({ type: "done", job: data.job, error: (e as Error).message });
  }
  cancelled.delete(data.job);
};
