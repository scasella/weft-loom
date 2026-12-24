import type { EditorSurfaceAdapter } from "../engine/types";
import { type Lens, type Thresholds, unscoredRanges } from "../loom/lenses";
import type { LoomNode } from "../loom/types";
import { HOME, Lamp, nearer, sunFrom, upFrom, type Vec } from "./lamp";
import { motion } from "./motion";
import { PALETTES, type Palette, ReliefRenderer, type Shape } from "./renderer";
import { type Box, outlines, rise, type Side } from "./tiles";

export interface Scene {
  node: LoomNode;
  lens: Lens;
  thresholds: Thresholds;
  /** The span being inspected, if any */
  active: number;
}

interface Piece extends Box {
  /** Index of the span, or -1 for a stretch without scores */
  span: number;
  key: number;
}

const KEY = 0x4000000;
/** Beyond this the display cannot show the difference, and the cost grows with the square */
const MAX_SCALE = 2;
const RISE_MS = 70;
const TILT_MS = 560;
/** The light follows the hand a little late, as if it hung from something. */
const SWAY_MS = 90;
const still = matchMedia("(prefers-reduced-motion: reduce)");

/**
 * Keeps the raised words in step with the text. The canvas lies in the scrolling content and is taller than the view,
 * so the browser scrolls tiles and words together. It is only moved and redrawn when the view nears its edge.
 */
export class ReliefLayer {
  private box = document.createElement("div");
  private renderer = new ReliefRenderer();
  private scene: Scene | null = null;
  private pieces: Piece[] = [];
  private heights = new Map<number, { h: number; side: Side; tint: number }>();
  private top = 0;
  private frame = 0;
  private then = 0;
  /** The text or its layout changed, so every place is measured again */
  private stale = true;
  /** The view neared the edge of the canvas. Nothing moved, so only the words that come into it are measured. */
  private reach = false;
  /** Where each stretch of text lies, in the whole scrolling content */
  private places = new Map<number, Box[]>();
  /** Something other than the light changed since the last picture */
  private changed = true;
  private light: Vec = HOME;
  private aim: Vec = HOME;
  private wanted = false;
  private deaf: (() => void) | null = null;
  private sway: { last: number; n: number; took: number; worst: number; more: boolean } | null = null;
  private offs: (() => void)[] = [];
  private follow: () => void;

  constructor(
    private surface: EditorSurfaceAdapter,
    private host: HTMLElement,
    /** The browser took the graphics memory back, as iOS does with pages in the background. This layer is finished. */
    private gone: () => void,
  ) {
    this.box.className = "weft-relief";
    this.box.setAttribute("aria-hidden", "true");
    this.box.append(this.renderer.canvas);
    this.follow = surface.underlay(this.box);
    const again = () => this.invalidate();
    const scroll = () => {
      if (this.nearEdge()) this.reach = true;
      else if (!this.side) return;
      this.wake();
    };
    const { scroller } = surface;
    scroller.addEventListener("scroll", scroll, { passive: true });
    const ro = new ResizeObserver(again);
    ro.observe(host);
    document.fonts?.addEventListener("loadingdone", again);
    // Theme and font are attributes on <html>, and the system can change the theme without telling the store.
    const mo = new MutationObserver(again);
    mo.observe(document.documentElement, { attributeFilter: ["data-theme", "data-font"] });
    this.renderer.canvas.addEventListener("webglcontextlost", this.lost);
    still.addEventListener("change", this.tend);
    document.addEventListener("visibilitychange", this.tend);
    this.offs = [
      motion.subscribe(this.tend),
      () => still.removeEventListener("change", this.tend),
      () => document.removeEventListener("visibilitychange", this.tend),
      () => this.deaf?.(),
      surface.onLayout(again),
      () => scroller.removeEventListener("scroll", scroll),
      () => ro.disconnect(),
      () => mo.disconnect(),
      () => document.fonts?.removeEventListener("loadingdone", again),
    ];
    document.documentElement.dataset.relief = "";
  }

  destroy() {
    cancelAnimationFrame(this.frame);
    for (const off of this.offs) off();
    this.renderer.canvas.removeEventListener("webglcontextlost", this.lost);
    this.renderer.destroy();
    this.lay();
    this.box.remove();
    delete document.documentElement.dataset.relief;
  }

  private lost = () => {
    this.destroy();
    this.gone();
  };

  show(scene: Scene) {
    const was = this.scene;
    this.scene = scene;
    this.tend();
    if (was?.node.text !== scene.node.text || was.node.spans !== scene.node.spans) this.stale = true;
    this.wake();
  }

  /** Lets the light move with the phone. */
  follows(on: boolean) {
    if (on === this.wanted) return;
    this.wanted = on;
    this.tend();
  }

  /** Listens to the phone only while that can be seen, and wanted. */
  private tend = () => {
    const { state } = motion.get();
    const on = this.wanted && (state === "on" || state === "silent") && !still.matches && !this.tilted && this.scene?.lens !== "clean" && document.visibilityState === "visible";
    if (on === !!this.deaf) return;
    if (!on) {
      this.deaf!();
      this.deaf = null;
      this.aim = HOME;
      if (this.light !== HOME) this.wake(false);
      return;
    }
    let lamp = new Lamp();
    let angle = NaN;
    this.deaf = motion.listen((beta, gamma) => {
      const now = screen.orientation?.angle ?? 0;
      // Turned or unfolded: this is the new way of holding it.
      if (now !== angle) lamp = new Lamp();
      angle = now;
      // Typing knocks the phone about.
      if (document.documentElement.hasAttribute("data-keyboard")) return;
      if (!lamp.feel(upFrom(beta, gamma, angle), performance.now())) return;
      this.aim = lamp.aim;
      this.wake(false);
    });
  };

  /** Looks at the page from the side, or from above again. */
  tilt(on: boolean) {
    if (on === this.tilted) return;
    this.tilted = on;
    this.tend();
    if (on && !this.side) {
      try {
        this.side = new ReliefRenderer(true);
      } catch {
        return;
      }
      this.side.canvas.className = "weft-side";
      this.side.canvas.setAttribute("aria-hidden", "true");
      this.side.canvas.addEventListener("webglcontextlost", this.lost);
      this.host.append(this.side.canvas);
      this.stale = true;
    }
    this.wake();
  }

  /** Takes the view from the side away once the page lies flat. */
  private lay() {
    this.side?.canvas.removeEventListener("webglcontextlost", this.lost);
    this.side?.destroy();
    this.side = null;
    this.host.classList.remove("tilted");
  }

  /** The words moved: measure them again before the next frame. */
  invalidate() {
    this.stale = true;
    this.wake();
  }

  private wake(changed = true) {
    if (changed) this.changed = true;
    if (this.frame) return;
    this.then = performance.now();
    this.frame = requestAnimationFrame(this.tick);
  }

  private get spare() {
    return Math.round(Math.min(700, Math.max(240, this.host.clientHeight * 0.8)));
  }

  private nearEdge() {
    const y = this.surface.scroller.scrollTop;
    const view = this.host.clientHeight;
    const end = Math.max(0, this.surface.contentHeight - view);
    const bottom = this.top + this.renderer.canvas.clientHeight;
    const margin = this.spare * 0.4;
    return (y - this.top < margin && this.top > 0) || (bottom - y - view < margin && y < end - 1 && bottom < end + view - 1);
  }

  private measure() {
    const { surface, host } = this;
    const { node } = this.scene!;
    const width = host.clientWidth;
    const view = host.clientHeight;
    if (!width || !view || surface.getValue() !== node.text) {
      this.pieces = [];
      return;
    }
    const y = surface.scroller.scrollTop;
    const content = surface.contentHeight;
    const height = Math.min(Math.max(view, content), view + 2 * this.spare);
    this.top = Math.round(Math.max(0, Math.min(y - this.spare, content - height)));
    const origin = host.getBoundingClientRect();
    const { places } = this;
    const seen = surface.getOffsetsBetween(origin.top - y + this.top - 60, origin.top - y + this.top + height + 60);

    const found: Piece[] = [];
    const add = (start: number, end: number, span: number) => {
      // The space before a word belongs to the page, not to its tile.
      while (start < end && /\s/.test(node.text[start])) start++;
      while (end > start && /\s/.test(node.text[end - 1])) end--;
      if (start === end) return;
      const key = start * KEY + (end - start);
      let at = places.get(key);
      if (!at) places.set(key, (at = surface.getRects(start, end).map((r) => ({ x: r.left - origin.left, y: r.top + y - origin.top, w: r.width, h: r.height }))));
      at.forEach((r, i) => found.push({ ...r, y: r.y - this.top, span, key: key + i / 64 }));
    };
    const { spans } = node;
    let i = 0;
    let to = spans.length;
    while (i < to) {
      const mid = (i + to) >>> 1;
      if (spans[mid].end <= seen.start) i = mid + 1;
      else to = mid;
    }
    for (; i < spans.length && spans[i].start < seen.end; i++) add(spans[i].start, spans[i].end, i);

    // Neighbours share the space between them, so outlines are made a line at a time.
    const em = parseFloat(getComputedStyle(surface.scroller).getPropertyValue("--text-size")) || 20;
    const pieces: Piece[] = [];
    for (let a = 0; a < found.length; ) {
      let b = a + 1;
      while (b < found.length && Math.abs(found[b].y - found[a].y) < 4) b++;
      const line = found.slice(a, b);
      outlines(line, em).forEach((o, k) => pieces.push({ ...line[k], ...o }));
      a = b;
    }
    found.length = 0;
    if (spans.length) for (const u of unscoredRanges(node)) if (u.end > seen.start && u.start < seen.end) add(Math.max(u.start, seen.start), Math.min(u.end, seen.end), -1);
    for (const p of found) pieces.push({ ...p, ...outlines([p], em)[0] });
    this.pieces = pieces;
    this.em = em;
    this.renderer.resize(width, height, Math.min(MAX_SCALE, devicePixelRatio || 1));
    this.renderer.canvas.style.transform = `translateY(${this.top}px)`;
    this.box.style.height = `${content}px`;
    if (this.side) this.print(seen.start, seen.end);
    this.follow();
  }
  private em = 20;
  private tilted = false;
  /** 0 seen from above, 1 from the side */
  private lift = 0;
  private side: ReliefRenderer | null = null;

  /** Prints the words that the side view shows on its tiles and its page, where the browser has put them. */
  private print(start: number, end: number) {
    const { surface, renderer, side } = this;
    const w = renderer.canvas.clientWidth;
    const h = renderer.canvas.clientHeight;
    const scale = Math.min(MAX_SCALE, devicePixelRatio || 1, 4096 / Math.max(w, h));
    const picture = document.createElement("canvas");
    picture.width = Math.round(w * scale);
    picture.height = Math.round(h * scale);
    const c = picture.getContext("2d");
    if (!c) return;
    const css = getComputedStyle(this.scene!.node.text ? (surface.scroller.querySelector(".cm-content") ?? surface.scroller) : surface.scroller);
    c.scale(scale, scale);
    c.font = `${css.fontWeight} ${css.fontSize} ${css.fontFamily}`;
    c.fillStyle = "#000";
    const rise = c.measureText("x").fontBoundingBoxAscent;
    const origin = this.host.getBoundingClientRect();
    const dy = surface.scroller.scrollTop - this.top - origin.top;
    const put = (text: string, r: DOMRect) => c.fillText(text, r.left - origin.left, r.top + dy + rise);
    for (const m of this.scene!.node.text.slice(start, end).matchAll(/\S+/g)) {
      const at = start + m.index;
      const rects = surface.getRects(at, at + m[0].length);
      if (rects.length === 1) put(m[0], rects[0]);
      // A word broken over two lines
      else for (let i = 0; i < m[0].length; i++) for (const r of surface.getRects(at + i, at + i + 1)) put(m[0][i], r);
    }
    side!.print(picture);
  }

  private look(shapes: Shape[], palette: Palette) {
    const { side, host, surface } = this;
    if (!side) return;
    const w = host.clientWidth;
    const h = host.clientHeight;
    side.resize(this.renderer.canvas.clientWidth, this.renderer.canvas.clientHeight, Math.min(MAX_SCALE, devicePixelRatio || 1), { w, h });
    const t = this.lift * this.lift * (3 - 2 * this.lift);
    const turn = 0.366 * t;
    const pitch = 0.785 * t;
    // Far enough away for whole lines to fit
    const text = Math.min(w, 70 * this.em * 0.56) + 20;
    const zoom = 1 + (Math.min(1, w / (text * Math.cos(turn) + h * Math.sin(turn))) - 1) * t;
    // Lines rise to the right. On a wide, low page the end of the first one would leave the view at the top, tiles and all.
    const top = ((text / 2) * Math.sin(turn) + (h / 2) * Math.cos(turn)) * Math.cos(pitch) + 1.8 * this.em * Math.sin(pitch);
    const over = Math.max(0, top - h / 2 / zoom) / (Math.cos(turn) * Math.cos(pitch));
    side.draw(shapes, palette, this.em * 0.22, sunFrom(this.light), { x: w / 2, y: surface.scroller.scrollTop - this.top + h / 2 - Math.max(18 * t, over), zoom, turn, pitch });
    host.classList.add("tilted");
  }

  /** Times each stretch of moving light, for the settings to show: only the phone itself can say whether it is smooth. */
  private time(now: number, swaying: boolean) {
    if (!swaying) return;
    let s = this.sway;
    // The turn, and the light going home after it, are one movement.
    if (!s || now - s.last > 2500) s = this.sway = { last: now, n: 0, took: 0, worst: 0, more: false };
    // Only a wait for a picture that was asked for. Between two movements there is nothing to draw.
    if (s.more) {
      s.n++;
      s.took += now - s.last;
      s.worst = Math.max(s.worst, now - s.last);
    }
    s.last = now;
    s.more = this.light !== this.aim;
    if (!s.more && s.n > 20) motion.moved({ fps: (s.n * 1000) / s.took, worst: s.worst });
  }

  private tick = (now: number) => {
    this.frame = 0;
    const s = this.scene;
    if (!s) return;
    if (this.stale) this.places.clear();
    if (this.stale || this.reach) {
      this.stale = this.reach = false;
      this.measure();
    }
    const elapsed = now - this.then;
    const k = still.matches ? 1 : 1 - Math.exp(-Math.min(64, elapsed) / RISE_MS);
    this.then = now;
    const swaying = this.light !== this.aim;
    if (swaying) this.light = still.matches ? this.aim : nearer(this.light, this.aim, 1 - Math.exp(-Math.min(64, elapsed) / SWAY_MS));
    this.time(now, swaying);
    if (!this.changed && !this.side) {
      this.renderer.relight(sunFrom(this.light));
      if (this.light !== this.aim) this.frame = requestAnimationFrame(this.tick);
      return;
    }
    let moving = false;
    const shapes: Shape[] = [];
    const next: typeof this.heights = new Map();
    for (const p of this.pieces) {
      let goal = p.span < 0 ? (s.lens === "clean" ? null : { h: -0.13, side: "human" as Side }) : rise(s.node.spans[p.span], s.lens, s.thresholds);
      let tint = 0;
      if (p.span >= 0 && p.span === s.active) {
        goal = { h: Math.max(1.3, goal?.h ?? 0), side: "active" };
        tint = 1;
      }
      const was = this.heights.get(p.key);
      if (!goal && !was) continue;
      let h = was?.h ?? 0;
      const to = goal?.h ?? 0;
      h += (to - h) * k;
      if (Math.abs(to - h) < 0.012) h = to;
      else moving = true;
      // A tile keeps its colour while it sinks.
      const side = goal?.side ?? was!.side;
      let t = was?.tint ?? 0;
      t += (tint - t) * k;
      if (Math.abs(tint - t) < 0.02) t = tint;
      else moving = true;
      if (h === 0 && !goal) continue;
      next.set(p.key, { h, side, tint: t });
      shapes.push({ x: p.x, y: p.y, w: p.w, h: p.h, z: h * this.em, side, tint: t });
    }
    this.heights = next;
    const palette = PALETTES[document.documentElement.dataset.theme === "dark" ? "dark" : "light"];
    if (this.lift !== Number(this.tilted)) {
      const step = still.matches ? 1 : Math.min(40, elapsed) / TILT_MS;
      this.lift = this.tilted ? Math.min(1, this.lift + step) : Math.max(0, this.lift - step);
      moving = true;
    }
    if (this.side && !this.tilted && this.lift === 0) this.lay();
    if (this.side) this.look(shapes, palette);
    else this.renderer.draw(shapes, palette, this.em * 0.22, sunFrom(this.light));
    this.changed = moving;
    if (moving || this.light !== this.aim) this.frame = requestAnimationFrame(this.tick);
  };
}
