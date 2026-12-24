import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { EditorSelection, EditorState, StateEffect, StateField, Transaction, type Range } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, keymap } from "@codemirror/view";
import { commonPrefixLength } from "../loom/spans";
import { Emitter, visibleEnd } from "./emitter";
import type { EditorSurfaceAdapter, HighlightLayer } from "./types";

const setDecorations = StateEffect.define<DecorationSet>();

const decorationField = StateField.define<DecorationSet>({
  create: () => Decoration.none,
  update(value, tr) {
    for (const e of tr.effects) if (e.is(setDecorations)) return e.value;
    return value.map(tr.changes);
  },
  provide: (f) => EditorView.decorations.from(f),
});

/**
 * Fallback engine for browsers without OpaqueRange. This is the only module that
 * imports CodeMirror; it is loaded on demand so the primary path never downloads it.
 */
export class CodeMirrorFallbackAdapter implements EditorSurfaceAdapter {
  readonly engine = "codemirror" as const;
  private view!: EditorView;
  private changes = new Emitter<[string, number]>();
  private carets = new Emitter<[number]>();
  private layouts = new Emitter<[]>();
  private layers = new Map<string, HighlightLayer>();
  private marks = new Map<string, Decoration>();
  private last = "";
  private programmatic = false;
  private lastCaret = -1;

  mount(container: HTMLElement) {
    this.view = new EditorView({
      parent: container,
      state: EditorState.create({
        doc: "",
        extensions: [
          history(),
          keymap.of([...historyKeymap, ...defaultKeymap.filter((k) => !/Mod-|Ctrl-|Alt-/.test((k.key ?? "") + (k.mac ?? "")))]),
          EditorView.lineWrapping,
          // On a wide screen Safari floats a bar above its keyboard and counts the space behind it as visible, so type clear of it.
          EditorView.scrollMargins.of(() => (document.documentElement.hasAttribute("data-keyboard") ? { bottom: 80 } : null)),
          decorationField,
          // Through the facet, because CodeMirror rewrites this attribute whenever focus changes.
          EditorView.editorAttributes.of({ class: "weft-surface-cm" }),
          EditorView.contentAttributes.of({ "aria-label": "Loom text", spellcheck: "false", autocorrect: "off", autocapitalize: "off" }),
          EditorView.updateListener.of((u) => {
            if (u.geometryChanged || u.viewportChanged) this.layouts.emit();
            if (u.docChanged && !this.programmatic) {
              const text = u.state.doc.toString();
              const editOffset = commonPrefixLength(this.last, text);
              this.last = text;
              this.changes.emit(text, editOffset);
              this.emitCaret(true);
            } else if (u.selectionSet) {
              this.emitCaret(false);
            }
          }),
        ],
      }),
    });
  }

  destroy() {
    this.changes.clear();
    this.carets.clear();
    this.layouts.clear();
    this.view.destroy();
  }

  private emitCaret(force: boolean) {
    const c = this.view.state.selection.main.head;
    if (!force && c === this.lastCaret) return;
    this.lastCaret = c;
    this.carets.emit(c);
  }

  setValue(text: string, selection?: { start: number; end: number }) {
    const old = this.view.state.doc.toString();
    if (text !== old) {
      const keep = commonPrefixLength(old, text);
      this.programmatic = true;
      try {
        this.view.dispatch({
          changes: { from: keep, to: old.length, insert: text.slice(keep) },
          annotations: Transaction.addToHistory.of(false),
        });
      } finally {
        this.programmatic = false;
      }
      this.last = this.view.state.doc.toString();
    }
    if (selection) this.setSelection(selection.start, selection.end);
  }

  getValue() {
    return this.last;
  }

  private mark(name: string): Decoration {
    let m = this.marks.get(name);
    if (!m) this.marks.set(name, (m = Decoration.mark({ class: name })));
    return m;
  }

  setHighlights(layers: HighlightLayer[]) {
    for (const l of layers) this.layers.set(l.name, l);
    const max = this.view.state.doc.length;
    const ranges: Range<Decoration>[] = [];
    for (const { name, ranges: rs } of this.layers.values()) {
      const m = this.mark(name);
      for (const r of rs) {
        const end = Math.min(r.end, max);
        if (end > r.start) ranges.push(m.range(r.start, end));
      }
    }
    this.view.dispatch({ effects: setDecorations.of(Decoration.set(ranges, true)) });
  }

  getOffsetFromPoint(x: number, y: number): number | null {
    const at = this.view.posAtCoords({ x, y });
    if (at === null) return null;
    for (const o of [at, at - 1]) {
      if (o < 0 || o >= this.view.state.doc.length) continue;
      if (this.rects(o, o + 1).some((r) => x >= r.left - 0.5 && x <= r.right + 0.5 && y >= r.top - 4 && y <= r.bottom + 4)) return o;
    }
    return null;
  }

  private rects(start: number, end: number): DOMRect[] {
    const a = this.view.domAtPos(start, 1);
    const b = this.view.domAtPos(end, -1);
    const r = document.createRange();
    try {
      r.setStart(a.node, a.offset);
      r.setEnd(b.node, b.offset);
    } catch {
      return [];
    }
    return [...r.getClientRects()];
  }

  getRectForRange(start: number, end: number): DOMRect | null {
    const rects = this.rects(start, visibleEnd(this.last, start, end));
    const last = rects.filter((r) => r.width > 0).at(-1);
    if (last) return last;
    const c = this.view.coordsAtPos(start);
    return c ? new DOMRect(c.left, c.top, 1, c.bottom - c.top) : null;
  }

  getRects(start: number, end: number) {
    return this.rects(start, visibleEnd(this.last, start, end)).filter((r) => r.width > 0);
  }
  getOffsetsBetween(top: number, bottom: number) {
    // Only this much is laid out. CodeMirror keeps about a thousand pixels ready on either side of the screen.
    const { from, to } = this.view.viewport;
    const at = this.view.documentTop;
    const clamp = (y: number, end: boolean) => {
      const b = this.view.lineBlockAtHeight(y - at);
      return Math.max(from, Math.min(to, end ? b.to : b.from));
    };
    return { start: clamp(top, false), end: clamp(bottom, true) };
  }
  get scroller() {
    return this.view.scrollDOM;
  }
  get contentHeight() {
    return this.view.contentDOM.offsetHeight;
  }
  underlay(el: HTMLElement) {
    this.view.scrollDOM.append(el);
    return () => {};
  }
  onLayout(cb: () => void) {
    return this.layouts.on(cb);
  }
  onChange(cb: (newText: string, editOffset: number) => void) {
    return this.changes.on(cb);
  }
  onCaretChange(cb: (offset: number) => void) {
    return this.carets.on(cb);
  }
  getSelection() {
    const { from, to } = this.view.state.selection.main;
    return { start: from, end: to };
  }
  setSelection(start: number, end = start) {
    const max = this.view.state.doc.length;
    this.view.dispatch({ selection: EditorSelection.single(Math.min(start, max), Math.min(end, max)) });
  }
  focus() {
    // Not contentDOM.focus(): that leaves the caret at the start of the text until CodeMirror notices, which it may not.
    this.view.focus();
  }
  revealOffset(offset: number, below = 96) {
    const at = Math.min(offset, this.view.state.doc.length);
    const box = this.view.scrollDOM;
    const r = this.view.coordsAtPos(at);
    if (!r) return this.view.dispatch({ effects: EditorView.scrollIntoView(at, { y: "center" }) });
    const { top, bottom } = box.getBoundingClientRect();
    // Room for the lines before it, or as much of that as a short view has.
    const before = Math.max(0, Math.min(96, bottom - below - top - (r.bottom - r.top)));
    const need = r.bottom - bottom + below;
    if (r.top < top + 48) box.scrollTop += r.top - top - before;
    // Go a little further for room to grow, but not so far that the lines before it leave the top.
    else if (need > 0) box.scrollTop += need + Math.max(0, Math.min(64, r.top - top - need - 96));
  }
  setKeyboard(on: boolean) {
    this.view.contentDOM.inputMode = on ? "" : "none";
  }
  setSpellcheck(on: boolean) {
    this.view.contentDOM.spellcheck = on;
  }
}
