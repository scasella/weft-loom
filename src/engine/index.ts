import { chooseEngine } from "./detect";
import { OpaqueRangeTextareaAdapter } from "./OpaqueRangeTextareaAdapter";
import type { EditorSurfaceAdapter, EngineName } from "./types";

export async function createSurface(preference: EngineName | "auto"): Promise<EditorSurfaceAdapter> {
  if (chooseEngine(preference) === "opaque-range") return new OpaqueRangeTextareaAdapter();
  const { CodeMirrorFallbackAdapter } = await import("./CodeMirrorFallbackAdapter");
  return new CodeMirrorFallbackAdapter();
}

export { detectOpaqueRange } from "./detect";
export type * from "./types";
