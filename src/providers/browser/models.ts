export interface BrowserModel {
  label: string;
  repo: string;
  /** Pinned, so a change upstream can never change what visitors run */
  revision: string;
  /** Size of the weights */
  bytes: number;
  note: string;
}

export const BROWSER_MODELS = {
  "smollm2-360m": {
    label: "SmolLM2 360M",
    repo: "HuggingFaceTB/SmolLM2-360M-Instruct",
    revision: "a10cc1512eabd3dde888204e902eca88bddb4951",
    bytes: 272_737_000,
    note: "Writes better.",
  },
  "smollm2-135m": {
    label: "SmolLM2 135M",
    repo: "onnx-community/SmolLM2-135M-ONNX",
    revision: "d0ae6834f1df45e0e95b5fdae95e536f9ca7cd3f",
    bytes: 117_000_000,
    note: "Smaller and quicker to start, but rambles more.",
  },
} satisfies Record<string, BrowserModel>;

export type BrowserModelId = keyof typeof BROWSER_MODELS;
/** 4-bit weights, 16-bit arithmetic */
export const DTYPE = "q4f16";
export const CONTEXT = 8192;
