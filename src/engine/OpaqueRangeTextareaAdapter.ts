import { commonPrefixLength } from "../loom/spans";
import { detectOpaqueRange, type OpaqueRange, type OpaqueRangeTextArea } from "./detect";
import { Emitter, visibleEnd } from "./emitter";
import { GeometryClone } from "./geometryClone";
import type { EditorSurfaceAdapter, HighlightLayer } from "./types";


const TIMELINE = typeof CSS !== "undefined" && CSS.supports("animation-timeline: scroll()");

/** 2^26: start * KEY + length stays an exact integer for documents up to 64M characters */
const KEY = 0x4000000;

interface Bucket {
  highlight: Highlight;
  /** Range keys in order, to spot unchanged and append-only updates */
  keys: number[];
}

/**
 * Primary engine: a native <textarea> painted through CSS.highlights.
 * The textarea never gains child nodes and its value is never altered for display.
 */
export class OpaqueRangeTextareaAdapter implements EditorSurfaceAdapter {
  readonly engine = "opaque-range" as const;
  private el = document.createElement("textarea") as OpaqueRangeTextArea;
  private clone = new GeometryClone(this.el);
  private nativeGeometry = detectOpaqueRange().nativeGeometry;
  private changes = new Emitter<[string, number]>();
  private carets = new Emitter<[number]>();
  private last = "";
  private lastCaret = -1;
  /** One live range per distinct span, shared by all layers that contain it */
  private pool = new Map<number, OpaqueRange>();
  private buckets = new Map<string, Bucket>();
  private moving: HTMLElement | null = null;

  mount(container: HTMLElement) {
    const el = this.el;
    el.className = "weft-surface";
    el.setAttribute("aria-label", "Loom text");
    el.autocomplete = "off";
    el.setAttribute("autocorrect", "off");
    el.setAttribute("autocapitalize", "off");
    el.spellcheck = false;
    container.append(el);
    el.addEventListener("input", this.onInput);
    if (!TIMELINE) el.addEventListener("scroll", this.follow, { passive: true });
    document.addEventListener("selectionchange", this.onSelection);
  }

  destroy() {
    this.el.removeEventListener("input", this.onInput);
    document.removeEventListener("selectionchange", this.onSelection);
    for (const name of this.buckets.keys()) CSS.highlights.delete(name);
    this.buckets.clear();
    this.dropRangesAfter(-1);
    this.clone.destroy();
    this.changes.clear();
    this.carets.clear();
    this.moving?.remove();
    this.el.remove();
  }

  private onInput = () => {
    const text = this.el.value;
    if (text === this.last) return;
    const editOffset = commonPrefixLength(this.last, text);
    this.last = text;
    this.dropRangesAfter(editOffset);
    this.changes.emit(text, editOffset);
    this.emitCaret(true);
  };

  private onSelection = () => {
    if (document.activeElement === this.el) this.emitCaret(false);
  };

  private emitCaret(force: boolean) {
    const c = this.el.selectionEnd;
    if (!force && c === this.lastCaret) return;
    this.lastCaret = c;
    this.carets.emit(c);
  }

  /** The browser moves live ranges when text changes, so any range past the edit no longer matches its key. */
  private dropRangesAfter(offset: number) {
    for (const [key, r] of this.pool) {
      const end = Math.floor(key / KEY) + (key % KEY);
      if (end > offset) {
        for (const b of this.buckets.values()) b.highlight.delete(r as unknown as Range);
        r.disconnect();
        this.pool.delete(key);
      }
    }
    for (const b of this.buckets.values()) {
      // Mark stale so the next setHighlights rebuilds from the pool.
      if (b.keys.some((k) => !this.pool.has(k))) b.keys = [-1];
    }
  }

  setValue(text: string, selection?: { start: number; end: number }) {
    const el = this.el;
    const old = el.value;
    if (text !== old) {
      if (text.startsWith(old)) {
        // Streaming append: existing ranges, selection and scroll position all survive.
        const { selectionStart, selectionEnd, scrollTop } = el;
        el.setRangeText(text.slice(old.length), old.length, old.length, "preserve");
        if (el.selectionStart !== selectionStart || el.selectionEnd !== selectionEnd) el.setSelectionRange(selectionStart, selectionEnd);
        if (el.scrollTop !== scrollTop) el.scrollTop = scrollTop;
      } else {
        const keep = commonPrefixLength(old, text);
        const { scrollTop } = el;
        // Replace only what differs so ranges in the shared prefix stay live.
        el.setRangeText(text.slice(keep), keep, old.length, "preserve");
        el.scrollTop = scrollTop;
        this.dropRangesAfter(keep);
      }
      this.last = el.value;
    }
    if (selection) this.setSelection(selection.start, selection.end);
  }

  getValue() {
    return this.el.value;
  }

  private range(start: number, end: number): { key: number; r: OpaqueRange } {
    const key = start * KEY + (end - start);
    let r = this.pool.get(key);
    if (!r) {
      r = this.el.createValueRange(start, end);
      this.pool.set(key, r);
    }
    return { key, r };
  }

  setHighlights(layers: HighlightLayer[]) {
    const max = this.el.value.length;
    for (const layer of layers) {
      let b = this.buckets.get(layer.name);
      if (!b) {
        b = { highlight: new Highlight(), keys: [] };
        if (layer.name === "weft-active-token") b.highlight.priority = 2;
        else if (layer.name === "weft-unscored") b.highlight.priority = 1;
        this.buckets.set(layer.name, b);
        CSS.highlights.set(layer.name, b.highlight);
      }
      const { ranges } = layer;
      // How much of the bucket is already right? Streaming only ever adds to the end.
      let same = 0;
      while (same < b.keys.length && same < ranges.length && b.keys[same] === ranges[same].start * KEY + (ranges[same].end - ranges[same].start)) same++;
      if (same < b.keys.length) {
        b.highlight.clear();
        b.keys = [];
        same = 0;
      }
      for (let i = same; i < ranges.length; i++) {
        const { start } = ranges[i];
        const end = Math.min(ranges[i].end, max);
        if (end <= start) continue;
        const { key, r } = this.range(start, end);
        b.highlight.add(r as unknown as Range);
        b.keys.push(key);
      }
    }
    // Merged ranges (unscored, provenance runs) grow while streaming and leave old versions behind.
    if (this.pool.size > 512) this.sweep();
  }

  private sweep() {
    let live = 0;
    for (const b of this.buckets.values()) live += b.keys.length;
    if (this.pool.size <= live) return; // cheap test: every pooled range may still be in use
    const used = new Set<number>();
    for (const b of this.buckets.values()) for (const k of b.keys) used.add(k);
    for (const [k, r] of this.pool) {
      if (!used.has(k)) {
        r.disconnect();
        this.pool.delete(k);
      }
    }
  }

  getOffsetFromPoint(x: number, y: number): number | null {
    const box = this.el.getBoundingClientRect();
    if (x < box.left || x > box.right || y < box.top || y > box.bottom) return null;
    let caret: number;
    if (this.nativeGeometry) {
      const pos = document.caretPositionFromPoint(x, y);
      if (!pos || pos.offsetNode !== this.el) return null;
      caret = pos.offset;
    } else {
      caret = this.clone.offsetAt(x, y);
    }
    // A caret position is a gap between characters. Return the character actually under the point.
    for (const at of [caret, caret - 1]) {
      if (at < 0 || at >= this.el.value.length) continue;
      if (this.rects(at, at + 1).some((r) => x >= r.left - 0.5 && x <= r.right + 0.5 && y >= r.top - 4 && y <= r.bottom + 4)) return at;
    }
    return null;
  }

  private rects(start: number, end: number): DOMRect[] {
    if (!this.nativeGeometry) return this.clone.rects(start, end);
    const r = this.el.createValueRange(start, end);
    const list = [...r.getClientRects()];
    r.disconnect();
    return list;
  }

  getRectForRange(start: number, end: number): DOMRect | null {
    const rects = this.rects(start, visibleEnd(this.el.value, start, end));
    if (!rects.length) return null;
    // A token that wraps gets the box of its last visible piece, not a page-wide union.
    return rects.filter((r) => r.width > 0).at(-1) ?? rects[0];
  }

  getRects(start: number, end: number) {
    return this.rects(start, visibleEnd(this.el.value, start, end)).filter((r) => r.width > 0);
  }
  getOffsetsBetween(top: number, bottom: number) {
    const n = this.el.value.length;
    // Lines only ever go down the page, so the first character past a height can be found by halving.
    const past = (y: number) => {
      let lo = 0;
      let hi = n;
      while (lo < hi) {
        const mid = (lo + hi) >>> 1;
        const r = this.rects(mid, mid + 1).at(-1);
        if (r && r.bottom > y) hi = mid;
        else lo = mid + 1;
      }
      return lo;
    };
    return { start: Math.max(0, past(top) - 1), end: Math.min(n, past(bottom) + 1) };
  }
  get scroller() {
    return this.el;
  }
  get contentHeight() {
    return this.el.scrollHeight;
  }
  underlay(el: HTMLElement) {
    this.moving = el;
    this.el.before(el);
    this.follow();
    return this.follow;
  }
  onLayout() {
    return () => {};
  }
  /**
   * A textarea can hold no elements, so what lies behind it is moved to match its scrolling. Tied to a scroll timeline
   * the browser does that in step with the text; without one, a scroll event is the best there is.
   */
  private follow = () => {
    if (!this.moving) return;
    if (TIMELINE) this.moving.style.setProperty("--scroll-range", `${this.el.clientHeight - this.el.scrollHeight}px`);
    else this.moving.style.transform = `translateY(${-this.el.scrollTop}px)`;
  };
  onChange(cb: (newText: string, editOffset: number) => void) {
    return this.changes.on(cb);
  }
  onCaretChange(cb: (offset: number) => void) {
    return this.carets.on(cb);
  }
  getSelection() {
    return { start: this.el.selectionStart, end: this.el.selectionEnd };
  }
  setSelection(start: number, end = start) {
    this.el.setSelectionRange(start, end);
    this.emitCaret(false);
  }
  focus() {
    this.el.focus({ preventScroll: true });
  }
  revealOffset(offset: number, below = 96) {
    if (!this.el.value) return;
    const at = Math.max(0, Math.min(offset, this.el.value.length) - 1);
    const r = this.rects(at, at + 1).at(-1);
    if (!r) return;
    const box = this.el.getBoundingClientRect();
    if (r.top < box.top + 48) this.el.scrollTop += r.top - box.top - 120;
    else if (r.bottom > box.bottom - below) this.el.scrollTop += r.bottom - box.bottom + below + 64;
  }
  setKeyboard(on: boolean) {
    this.el.inputMode = on ? "" : "none";
  }
  setSpellcheck(on: boolean) {
    this.el.spellcheck = on;
  }
}
