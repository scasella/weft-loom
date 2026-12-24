import { appendTokens, createLoom, getNode } from "../loom/dag";
import { allLayers, DEFAULT_THRESHOLDS, type Lens } from "../loom/lenses";
import { candidate } from "../loom/math";
import { findSpanIndex } from "../loom/spans";
import type { LoomNode, ScoredToken } from "../loom/types";
import type { EditorSurfaceAdapter } from "./types";

export interface BenchmarkResult {
  engine: string;
  tokens: number;
  /** Re-bucket all layers after a threshold change and hand them to the engine: median, ms */
  rebucketMs: number;
  /** First paint of all layers on a fresh document, ms */
  firstMs: number;
  /** Lens switch, script plus forced style and layout, ms */
  lensMs: number;
  /** One offset lookup, ms */
  lookupMs: number;
  /** One keystroke-sized append plus highlight update, ms */
  appendMs: number;
  /** DOM nodes inside the editing surface */
  domNodes: number;
}

/** A deterministic scored document: varied surprise, entropy and margins, with wrapping paragraphs. */
export function syntheticNode(tokens: number): LoomNode {
  const words = [" the", " tide", " was", " quiet", ",", " and", " nobody", " spoke", " again", "."];
  let seed = 42;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  const toks: ScoredToken[] = Array.from({ length: tokens }, (_, i) => {
    const p = 0.05 + 0.94 * rnd() ** 0.6;
    const q = (1 - p) * (0.3 + 0.6 * rnd());
    const text = i % 90 === 89 ? "\n\n" : words[Math.floor(rnd() * words.length)];
    const lp = rnd() < 0.8 ? Math.log(p) : -6 * rnd();
    return { text, logprob: lp, topK: [candidate(text, Math.log(p)), candidate(" else", Math.log(q)), candidate(" so", Math.log((1 - p - q) * 0.8))] };
  });
  const l = createLoom("");
  return getNode(appendTokens(l, l.rootId, toks), l.rootId);
}

const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];

/** Measures a mounted surface. Replaces its contents: the caller restores them. */
export async function benchmark(surface: EditorSurfaceAdapter, root: ParentNode, tokens = 10_000): Promise<BenchmarkResult> {
  const node = syntheticNode(tokens);
  const html = document.documentElement;
  const lensBefore = html.dataset.lens;
  const timed = (f: () => void) => {
    const t = performance.now();
    f();
    return performance.now() - t;
  };
  const frame = () => new Promise((r) => setTimeout(r, 30));

  surface.setValue("");
  surface.setValue(node.text);
  const firstMs = timed(() => surface.setHighlights(allLayers(node, DEFAULT_THRESHOLDS)));
  await frame();

  const rebucket: number[] = [];
  for (let i = 0; i < 15; i++) {
    const t = { ...DEFAULT_THRESHOLDS, forkEntropy: 0.5 + (i % 5) * 0.12, forkMargin: 0.02 + (i % 4) * 0.05 };
    rebucket.push(timed(() => surface.setHighlights(allLayers(node, t))));
    await frame();
  }

  const lenses: Lens[] = ["surprise", "fork", "provenance", "clean"];
  const lens: number[] = [];
  for (let i = 0; i < 12; i++) {
    lens.push(timed(() => {
      html.dataset.lens = lenses[i % 4];
      void html.offsetHeight; // forces style recalculation and any layout now
    }));
    await frame();
  }
  html.dataset.lens = lensBefore;

  const looks = 20_000;
  let hits = 0;
  const lookup = timed(() => {
    for (let i = 0; i < looks; i++) hits += findSpanIndex(node.spans, (i * 7919) % node.text.length) >= 0 ? 1 : 0;
  });
  if (hits !== looks) throw new Error("lookup missed a token");

  const append: number[] = [];
  let grown = node;
  for (let i = 0; i < 10; i++) {
    const l = { version: 1 as const, id: "b", title: "", rootId: node.id, activeId: node.id, nodes: { [node.id]: grown } };
    append.push(timed(() => {
      grown = getNode(appendTokens(l, node.id, [{ text: " more", logprob: -1.5, topK: [candidate(" more", -1.5)] }]), node.id);
      surface.setValue(grown.text);
      surface.setHighlights(allLayers(grown, DEFAULT_THRESHOLDS));
    }));
    await frame();
  }

  const el = root.querySelector(".weft-surface, .cm-content");
  return {
    engine: surface.engine,
    tokens,
    firstMs,
    rebucketMs: median(rebucket),
    lensMs: median(lens),
    lookupMs: lookup / looks,
    appendMs: median(append),
    domNodes: el ? el.querySelectorAll("*").length : -1,
  };
}
