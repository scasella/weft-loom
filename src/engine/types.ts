export interface HighlightLayer {
  /** e.g. "weft-lp-0" .. "weft-lp-7", "weft-fork", "weft-unscored", "weft-active-token" */
  name: string;
  /** UTF-16 offsets in the pristine document string */
  ranges: Array<{ start: number; end: number }>;
}

export type EngineName = "opaque-range" | "codemirror";

export interface EditorSurfaceAdapter {
  readonly engine: EngineName;
  mount(container: HTMLElement): void;
  destroy(): void;
  setValue(text: string, selection?: { start: number; end: number }): void;
  getValue(): string;
  /** Replaces the ranges of the named layers. Layers not mentioned are left as they are. */
  setHighlights(layers: HighlightLayer[]): void;
  getOffsetFromPoint(clientX: number, clientY: number): number | null;
  getRectForRange(start: number, end: number): DOMRect | null;
  onChange(cb: (newText: string, editOffset: number) => void): () => void;
  onCaretChange(cb: (offset: number) => void): () => void;
  /** Selection, focus and scroll, needed by commands and popovers. */
  getSelection(): { start: number; end: number };
  setSelection(start: number, end?: number): void;
  focus(): void;
  /** Bring an offset into view, with at least `below` pixels of room under it when the text allows */
  revealOffset(offset: number, below?: number): void;
  setSpellcheck(on: boolean): void;
  /** Whether focusing the text may raise an on-screen keyboard */
  setKeyboard(on: boolean): void;
}
