import type { ScoredToken, TokenSpan } from "../loom/types";

export interface GenerateOptions {
  maxTokens: number;
  temperature: number;
  topP: number;
  minP?: number;
  /** How many alternatives to ask for per token (providers clamp to what the server allows) */
  topLogprobs: number;
  seed?: number;
  signal: AbortSignal;
}

export interface ScoreOptions {
  topLogprobs: number;
  signal: AbortSignal;
  /** Spans that are still valid for this exact text; step-by-step scorers reuse them. */
  known: readonly TokenSpan[];
  onProgress?: (done: number, total: number) => void;
}

export interface CheckResult {
  ok: boolean;
  detail: string;
  models: string[];
}

export interface InferenceProvider {
  readonly id: string;
  readonly label: string;
  /** Model name recorded on each node */
  readonly model: string;
  /** Yields whole-character tokens in order. Stops promptly when the signal aborts. */
  generate(prompt: string, options: GenerateOptions): AsyncIterable<ScoredToken>;
  /**
   * Teacher-forced scores whose texts join to exactly `text`. The first token has
   * no context, so it comes back with scored: false.
   */
  score(text: string, options: ScoreOptions): Promise<ScoredToken[]>;
  check(signal: AbortSignal): Promise<CheckResult>;
}

/** A capability gap in the server, as opposed to a failure. Shown as guidance, not as an error. */
export class RescoreUnsupportedError extends Error {
  override name = "RescoreUnsupportedError";
}

export class ProviderError extends Error {
  override name = "ProviderError";
}
