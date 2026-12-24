import type { HighlightLayer } from "../engine/types";
import { surpriseBin } from "./math";
import { overlapsRange } from "./spans";
import type { LoomNode, TokenSpan } from "./types";

export type Lens = "surprise" | "fork" | "provenance" | "clean";
export const LENSES: Lens[] = ["surprise", "fork", "provenance"];

export interface Thresholds {
  /** Fork-Finder: entropy above this is a fork (nats) */
  forkEntropy: number;
  /** Fork-Finder: top-1 minus top-2 probability below this is a fork */
  forkMargin: number;
  /** Provenance: a human token with surprise above this counts as an override (nats) */
  overrideSurprise: number;
}

export const DEFAULT_THRESHOLDS: Thresholds = { forkEntropy: 1.7, forkMargin: 0.02, overrideSurprise: 3 };

export function isFork(s: TokenSpan, t: Thresholds): boolean {
  return s.entropy > t.forkEntropy || s.top1Top2Margin < t.forkMargin;
}

const SURPRISE_NAMES = Array.from({ length: 8 }, (_, i) => `weft-lp-${i}`);

type Range = { start: number; end: number };

/** Text no span covers: the tail after an edit, plus any gap between spans. */
export function unscoredRanges(node: Pick<LoomNode, "text" | "spans">): Range[] {
  const out: Range[] = [];
  let at = 0;
  for (const s of node.spans) {
    if (s.start > at) out.push({ start: at, end: s.start });
    at = s.end;
  }
  if (at < node.text.length) out.push({ start: at, end: node.text.length });
  return out;
}

export function surpriseLayers(spans: readonly TokenSpan[]): HighlightLayer[] {
  const layers: HighlightLayer[] = SURPRISE_NAMES.map((name) => ({ name, ranges: [] }));
  // Bin 0 (near-certain tokens) is drawn transparent, so it is left empty: fewer live ranges.
  for (const s of spans) {
    const b = surpriseBin(s.chosenLogprob);
    if (b > 0) layers[b].ranges.push({ start: s.start, end: s.end });
  }
  return layers;
}

export function forkLayers(spans: readonly TokenSpan[], t: Thresholds): HighlightLayer[] {
  const fork: Range[] = [];
  const strong: Range[] = [];
  for (const s of spans) {
    if (isFork(s, t)) (s.entropy > t.forkEntropy + 0.9 ? strong : fork).push({ start: s.start, end: s.end });
  }
  return [
    { name: "weft-fork", ranges: fork },
    { name: "weft-fork-strong", ranges: strong },
  ];
}

export function provenanceLayers(node: Pick<LoomNode, "text" | "spans" | "human">, t: Thresholds): HighlightLayer[] {
  const model: Range[] = [];
  const human: Range[] = [];
  const override: Range[] = [];
  const splice: Range[] = [];
  for (const s of node.spans) {
    const r = { start: s.start, end: s.end };
    if (s.source === "human-spliced") splice.push(r);
    else if (s.source === "human-rescored") (-s.chosenLogprob > t.overrideSurprise ? override : human).push(r);
    else if (model.length && model[model.length - 1].end === r.start) model[model.length - 1].end = r.end;
    else model.push(r);
  }
  // Human text that has not been scored yet.
  const unscoredHuman: Range[] = [];
  for (const u of unscoredRanges(node)) {
    for (const h of node.human) {
      const start = Math.max(u.start, h.start);
      const end = Math.min(u.end, h.end);
      if (end > start) unscoredHuman.push({ start, end });
    }
  }
  return [
    { name: "weft-prov-model", ranges: model },
    { name: "weft-prov-human", ranges: human },
    { name: "weft-prov-human-unscored", ranges: unscoredHuman },
    { name: "weft-prov-override", ranges: override },
    { name: "weft-prov-splice", ranges: splice },
  ];
}

/**
 * Buckets for every lens at once. All of them stay registered, and CSS keyed on
 * <html data-lens> decides which are visible, so switching lenses touches no ranges.
 */
export function allLayers(node: Pick<LoomNode, "text" | "spans" | "human">, t: Thresholds): HighlightLayer[] {
  return [
    ...surpriseLayers(node.spans),
    ...forkLayers(node.spans, t),
    ...provenanceLayers(node, t),
    // Text typed before anything was scored is not "stale", so only flag it once there are scores.
    { name: "weft-unscored", ranges: node.spans.length ? unscoredRanges(node) : [] },
  ];
}

export const LAYER_NAMES = [
  ...SURPRISE_NAMES,
  "weft-fork",
  "weft-fork-strong",
  "weft-prov-model",
  "weft-prov-human",
  "weft-prov-human-unscored",
  "weft-prov-override",
  "weft-prov-splice",
  "weft-unscored",
  "weft-active-token",
];

export function isHuman(node: LoomNode, s: TokenSpan): boolean {
  return overlapsRange(node.human, s.start, s.end);
}
