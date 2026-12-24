/*
 * Fallback geometry for a runtime that can paint OpaqueRange but not measure it.
 * One hidden, off-screen clone of the textarea's text, built only when a hover or
 * popover asks, and rebuilt only if the text, width or font changed since.
 * Current Chrome answers natively, so this normally never gets created.
 */
const COPIED = [
  "fontFamily", "fontSize", "fontWeight", "fontStyle", "fontStretch", "fontVariantLigatures", "fontFeatureSettings", "fontKerning",
  "letterSpacing", "wordSpacing", "lineHeight", "textIndent", "textTransform", "textAlign", "direction", "tabSize",
  "paddingTop", "paddingRight", "paddingBottom", "paddingLeft",
  "borderTopWidth", "borderRightWidth", "borderBottomWidth", "borderLeftWidth",
] as const;

export class GeometryClone {
  private el: HTMLDivElement | null = null;
  private key = "";

  constructor(private textarea: HTMLTextAreaElement) {}

  private sync(): Text {
    if (!this.el) {
      this.el = document.createElement("div");
      this.el.setAttribute("aria-hidden", "true");
      this.el.append(document.createTextNode(""));
      document.body.append(this.el);
    }
    const node = this.el.firstChild as Text;
    const cs = getComputedStyle(this.textarea);
    const style = COPIED.map((p) => cs[p]).join("|") + this.textarea.clientWidth;
    if (style !== this.key) {
      this.key = style;
      Object.assign(this.el.style, {
        position: "fixed", left: "0", top: "0", visibility: "hidden", pointerEvents: "none", zIndex: "-1",
        whiteSpace: "pre-wrap", overflowWrap: "break-word", boxSizing: "border-box", borderStyle: "solid", borderColor: "transparent",
        width: `${this.textarea.clientWidth + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth)}px`,
      });
      for (const p of COPIED) this.el.style[p] = cs[p];
    }
    // A trailing newline needs something after it to get a line box.
    const text = this.textarea.value + "\u200b";
    if (node.data !== text) node.data = text;
    return node;
  }

  private delta() {
    const t = this.textarea.getBoundingClientRect();
    const c = this.el!.getBoundingClientRect();
    return { dx: t.left - c.left - this.textarea.scrollLeft, dy: t.top - c.top - this.textarea.scrollTop };
  }

  rects(start: number, end: number): DOMRect[] {
    const node = this.sync();
    const r = document.createRange();
    r.setStart(node, Math.min(start, node.length));
    r.setEnd(node, Math.min(end, node.length));
    const { dx, dy } = this.delta();
    return [...r.getClientRects()].map((b) => new DOMRect(b.x + dx, b.y + dy, b.width, b.height));
  }

  /** Point to offset by bisecting on character rects; hidden elements are invisible to hit testing. */
  offsetAt(x: number, y: number): number {
    const n = this.textarea.value.length;
    let lo = 0;
    let hi = n;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      const r = this.rects(mid, mid + 1).at(-1);
      if (!r || r.bottom < y || (r.top <= y && r.right <= x)) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  }

  destroy() {
    this.el?.remove();
    this.el = null;
    this.key = "";
  }
}
