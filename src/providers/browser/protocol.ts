import type { ScoredToken } from "../../loom/types";

export type ToWorker =
  | { type: "load"; repo: string; revision: string }
  | { type: "generate"; job: number; prompt: string; options: { maxTokens: number; temperature: number; topP: number; minP: number; topLogprobs: number; seed: number } }
  | { type: "score"; job: number; text: string; topLogprobs: number }
  | { type: "cancel"; job: number };

export type FromWorker =
  | { type: "progress"; loaded: number }
  | { type: "ready" }
  | { type: "failed"; message: string }
  | { type: "tokens"; job: number; tokens: ScoredToken[]; total?: number }
  | { type: "done"; job: number; error?: string };
