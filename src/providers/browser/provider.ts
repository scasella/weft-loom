import type { ScoredToken } from "../../loom/types";
import { assembleAll, Utf8TokenAssembler } from "../../loom/utf8";
import { type CheckResult, type GenerateOptions, type InferenceProvider, ProviderError, type ScoreOptions } from "../types";
import { BROWSER_MODELS, type BrowserModelId, DTYPE } from "./models";
import type { FromWorker, ToWorker } from "./protocol";

export interface EngineState {
  status: "idle" | "loading" | "ready" | "failed";
  model: BrowserModelId | null;
  /** Bytes fetched so far */
  loaded: number;
  error?: string;
}

type Job = { push(m: Extract<FromWorker, { type: "tokens" | "done" }>): void };

/** The one model running in this tab. Nothing is fetched until `load` is called. */
class BrowserEngine {
  private state: EngineState = { status: "idle", model: null, loaded: 0 };
  private listeners = new Set<() => void>();
  private worker: Worker | null = null;
  private loading: Promise<void> | null = null;
  private jobs = new Map<number, Job>();
  private nextJob = 1;

  get = () => this.state;
  subscribe = (f: () => void) => {
    this.listeners.add(f);
    return () => void this.listeners.delete(f);
  };
  private set(s: EngineState) {
    this.state = s;
    for (const f of this.listeners) f();
  }

  load(model: BrowserModelId): Promise<void> {
    if (this.loading && this.state.model === model) return this.loading;
    this.stop();
    this.set({ status: "loading", model, loaded: 0 });
    const { repo, revision } = BROWSER_MODELS[model];
    const worker = (this.worker = new Worker(new URL("./worker.ts", import.meta.url), { type: "module" }));
    this.loading = new Promise<void>((resolve, reject) => {
      const fail = (message: string) => {
        if (this.worker !== worker) return;
        this.stop();
        this.set({ status: "failed", model, loaded: 0, error: message });
        reject(new ProviderError(message));
      };
      // Without a message, the worker's own file did not load. In a tab left open, an update may have replaced it.
      worker.onerror = (e) => fail(e.message ? `The model stopped working: ${e.message}.` : "The model could not start because part of Weft did not load. Reload the page and try again.");
      worker.onmessage = ({ data }: MessageEvent<FromWorker>) => {
        if (this.worker !== worker) return;
        if (data.type === "progress") this.set({ status: "loading", model, loaded: data.loaded });
        else if (data.type === "failed") fail(/fetch|network/i.test(data.message) ? "The download was interrupted. Check your connection and try again." : `The model could not start: ${data.message}`);
        else if (data.type === "ready") {
          this.set({ status: "ready", model, loaded: 0 });
          resolve();
        } else this.jobs.get(data.job)?.push(data);
      };
    });
    this.loading.catch(() => {}); // callers that care await it themselves
    this.send({ type: "load", repo, revision });
    return this.loading;
  }

  /** Drops the model from memory and ends whatever it was doing. */
  stop() {
    this.worker?.terminate();
    this.worker = null;
    this.loading = null;
    for (const [job, j] of this.jobs) j.push({ type: "done", job, error: "The model was unloaded." });
    this.set({ status: "idle", model: null, loaded: 0 });
  }

  /** Has this browser kept the weights from an earlier visit? */
  async isDownloaded(model: BrowserModelId): Promise<boolean> {
    if (typeof caches === "undefined") return false;
    return (await ours(model)).some((r) => /\.onnx(_data)?$/.test(r.url));
  }

  async forget(model: BrowserModelId): Promise<void> {
    if (this.state.model === model) this.stop();
    const cache = await caches.open(CACHE);
    for (const r of await ours(model)) await cache.delete(r);
  }

  async *run(make: (job: number) => ToWorker, signal: AbortSignal): AsyncGenerator<Extract<FromWorker, { type: "tokens" }>> {
    const job = this.nextJob++;
    const queue: Extract<FromWorker, { type: "tokens" | "done" }>[] = [];
    let wake = () => {};
    let over = false;
    const nudge = () => wake();
    this.jobs.set(job, { push: (m) => (queue.push(m), wake()) });
    signal.addEventListener("abort", nudge);
    try {
      this.send(make(job));
      while (!signal.aborted) {
        const m = queue.shift();
        if (!m) await new Promise<void>((r) => (wake = r));
        else if (m.type === "tokens") yield m;
        else {
          over = true;
          if (m.error) throw new ProviderError(m.error);
          return;
        }
      }
    } finally {
      signal.removeEventListener("abort", nudge);
      this.jobs.delete(job);
      if (!over) this.send({ type: "cancel", job });
    }
  }

  private send(m: ToWorker) {
    this.worker?.postMessage(m);
  }
}

const CACHE = "transformers-cache"; // where transformers.js keeps what it downloads
async function ours(model: BrowserModelId): Promise<readonly Request[]> {
  const { repo, revision } = BROWSER_MODELS[model];
  return (await (await caches.open(CACHE)).keys()).filter((r) => r.url.includes(`/${repo}/`) && r.url.includes(revision) && (!r.url.includes(".onnx") || r.url.includes(DTYPE)));
}

export const browserEngine = new BrowserEngine();

let support: Promise<string | null> | null = null;
/** Why this browser cannot run a model, or null when it can. */
export function webGpuProblem(): Promise<string | null> {
  return (support ??= (async () => {
    if (!("gpu" in navigator)) return "This browser has no WebGPU, which the in-browser model needs. Recent versions of Chrome and Edge have it, and newer Safari may.";
    const adapter = await (navigator.gpu as { requestAdapter(): Promise<{ features: Set<string> } | null> }).requestAdapter().catch(() => null);
    if (!adapter) return "WebGPU is present, but no graphics device is available to it.";
    return adapter.features.has("shader-f16") ? null : "This graphics device cannot do 16-bit WebGPU arithmetic, which the in-browser model needs.";
  })());
}

export class BrowserProvider implements InferenceProvider {
  readonly id = "browser";
  constructor(private readonly key: BrowserModelId) {}
  get label() {
    return BROWSER_MODELS[this.key].label;
  }
  get model() {
    return this.label;
  }

  /** Loads from this browser's cache if it can, but never starts a download by itself. */
  private async ready(signal: AbortSignal) {
    const s = browserEngine.get();
    if (s.model !== this.key || (s.status !== "ready" && s.status !== "loading")) {
      const problem = await webGpuProblem();
      if (problem) throw new ProviderError(problem);
      if (!(await browserEngine.isDownloaded(this.key))) throw new ProviderError(`${this.label} is not downloaded yet. Start the download in Settings.`);
    }
    await browserEngine.load(this.key);
    signal.throwIfAborted();
  }

  async *generate(prompt: string, o: GenerateOptions): AsyncGenerator<ScoredToken> {
    await this.ready(o.signal);
    const seed = o.seed ?? Math.floor(Math.random() * 2 ** 32);
    const options = { maxTokens: o.maxTokens, temperature: o.temperature, topP: o.topP, minP: o.minP ?? 0, topLogprobs: o.topLogprobs, seed };
    const chars = new Utf8TokenAssembler();
    for await (const m of browserEngine.run((job) => ({ type: "generate", job, prompt, options }), o.signal)) for (const t of m.tokens) yield* chars.push(t);
    if (!o.signal.aborted) yield* chars.flush();
  }

  async score(text: string, o: ScoreOptions): Promise<ScoredToken[]> {
    await this.ready(o.signal);
    const out: ScoredToken[] = [];
    for await (const m of browserEngine.run((job) => ({ type: "score", job, text, topLogprobs: o.topLogprobs }), o.signal)) {
      out.push(...m.tokens);
      o.onProgress?.(out.length, m.total ?? 0);
    }
    o.signal.throwIfAborted();
    const tokens = assembleAll(out);
    if (tokens.map((t) => t.text).join("") !== text) throw new ProviderError("This text has characters the in-browser model cannot represent, so it cannot be rescored.");
    return tokens;
  }

  async check(): Promise<CheckResult> {
    const problem = await webGpuProblem();
    return { ok: !problem, detail: problem ?? "This browser can run the model.", models: [this.label] };
  }
}
