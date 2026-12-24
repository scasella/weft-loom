import type { EngineName } from "./types";

/*
 * OpaqueRange is not in lib.dom yet. These are the exact names exposed by
 * Chrome 159: HTMLTextAreaElement.prototype.createValueRange(start, end) returns
 * an OpaqueRange (an AbstractRange) with getClientRects(),
 * getBoundingClientRect() and disconnect().
 */
export interface OpaqueRange extends AbstractRange {
  getClientRects(): DOMRectList;
  getBoundingClientRect(): DOMRect;
  disconnect(): void;
}

export interface OpaqueRangeTextArea extends HTMLTextAreaElement {
  createValueRange(start: number, end: number): OpaqueRange;
}

export interface EngineSupport {
  supported: boolean;
  /** Why the primary engine is unavailable, for the settings drawer */
  reason: string | null;
  nativeGeometry: boolean;
}

let cached: EngineSupport | null = null;

/** Feature detection by behaviour, not by version: make a real range and put it in a real Highlight. */
export function detectOpaqueRange(): EngineSupport {
  if (cached) return cached;
  const no = (reason: string): EngineSupport => (cached = { supported: false, reason, nativeGeometry: false });
  if (typeof CSS === "undefined" || !("highlights" in CSS) || typeof Highlight !== "function") {
    return no("This browser has no CSS Custom Highlight API.");
  }
  const probe = document.createElement("textarea") as OpaqueRangeTextArea;
  if (typeof probe.createValueRange !== "function") {
    return no("This browser has no textarea.createValueRange() (OpaqueRange).");
  }
  try {
    probe.value = "weft";
    const r = probe.createValueRange(1, 3);
    if (r.startOffset !== 1 || r.endOffset !== 3) return no("createValueRange() returned unexpected offsets.");
    new Highlight(r as unknown as Range);
    const nativeGeometry = typeof r.getClientRects === "function" && typeof document.caretPositionFromPoint === "function";
    r.disconnect?.();
    return (cached = { supported: true, reason: null, nativeGeometry });
  } catch (e) {
    return no(`OpaqueRange failed its self-test: ${(e as Error).message}`);
  }
}

export function chooseEngine(preference: EngineName | "auto"): EngineName {
  const { supported } = detectOpaqueRange();
  if (!supported) return "codemirror";
  return preference === "auto" ? "opaque-range" : preference;
}
