import { useEffect, useRef, useState } from "react";
import { createSurface } from "../engine";
import type { EditorSurfaceAdapter, EngineName } from "../engine/types";
import { activeNode } from "../loom/dag";
import { allLayers, type Thresholds } from "../loom/lenses";
import { findSpanIndex } from "../loom/spans";
import type { LoomNode } from "../loom/types";
import { motion } from "../relief/motion";
import { ReliefLayer } from "../relief/ReliefLayer";
import { store } from "../state/store";
import { useStore } from "../state/useStore";
import { commandKeys } from "./commands";
import { keyLabel } from "./format";
import { Inspector } from "./Inspector";
import { useLayout } from "./layout";

const HOVER_MS = 40;
/** Time on a new token before an open peek moves to it, so the pointer can cross text to reach the popover */
const DWELL_MS = 140;

/** Pushes store state into an editor surface. Runs on every store change, outside React. */
function bindSurface(surface: EditorSurfaceAdapter): () => void {
  let node: LoomNode | null = null;
  let thresholds: Thresholds | null = null;
  let active: { id: string; index: number } | null = null;

  const sync = () => {
    const s = store.get();
    if (!s.ready) return;
    const next = activeNode(s.loom);
    const changed = next !== node || s.settings.thresholds !== thresholds;
    if (next.text !== node?.text && surface.getValue() !== next.text) {
      const old = surface.getValue();
      const sel = surface.getSelection();
      const appended = next.id === node?.id && next.text.startsWith(old);
      const follow = appended && s.streaming.has(next.id) && sel.start === old.length && sel.end === old.length;
      node = next; // before setValue, which can re-enter through caret events
      surface.setValue(next.text);
      if (follow) {
        // Keep the caret at the growing end, and keep it in view only if it already was.
        const visible = isVisible(surface, old.length);
        surface.setSelection(next.text.length);
        if (visible) surface.revealOffset(next.text.length);
      }
    }
    node = next;
    thresholds = s.settings.thresholds;
    if (changed) surface.setHighlights(allLayers(next, thresholds));

    const i = s.inspector;
    const span = i && i.nodeId === next.id ? next.spans[i.spanIndex] : undefined;
    if (span ? active?.id !== next.id || active.index !== span.index || changed : active) {
      surface.setHighlights([{ name: "weft-active-token", ranges: span ? [{ start: span.start, end: span.end }] : [] }]);
      active = span ? { id: next.id, index: span.index } : null;
    }
  };
  sync();
  return store.subscribe(sync);
}

/** Raises the words. Without WebGL the colour washes stay, and say the same thing. */
function raiseWords(surface: EditorSurfaceAdapter, host: HTMLElement): () => void {
  let layer: ReliefLayer | null = null;
  let since = 0;
  let tries = 3;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sync = () => {
    const { ready, loom, settings, inspector, tilted, turns } = store.get();
    if (!ready || !layer) return;
    layer.tilt(tilted);
    layer.follows(settings.movingLight);
    const node = activeNode(loom);
    layer.show({ node, lens: settings.lens, thresholds: settings.thresholds, active: inspector?.nodeId === node.id ? inspector.spanIndex : -1, turn: turns });
  };
  const raise = () => {
    clearTimeout(timer);
    if (layer || !tries || document.visibilityState === "hidden") return;
    try {
      layer = new ReliefLayer(surface, host, () => {
        layer = null;
        // iOS takes the memory of pages in the background, any number of times. Only give up on a device that never keeps it.
        tries = performance.now() - since > 1000 ? 3 : tries - 1;
        store.setRaised(false);
        timer = setTimeout(raise, 500);
      });
      since = performance.now();
      store.setRaised(true);
      sync();
    } catch {
      tries = 0;
    }
  };
  raise();
  // Still allowed from before? Asking again needs a tap, and that is up to the setting.
  if (store.get().settings.movingLight) void motion.ask();
  const off = store.subscribe(sync);
  document.addEventListener("visibilitychange", raise);
  return () => {
    clearTimeout(timer);
    off();
    document.removeEventListener("visibilitychange", raise);
    if (!layer) return;
    layer.destroy();
    store.setRaised(false);
  };
}

/** When the width changes, as it does on folding, the text rewraps. Keep the line being read where it was. */
function keepPlace(surface: EditorSurfaceAdapter, host: HTMLElement): (() => void) | undefined {
  const box = host.querySelector<HTMLElement>(".cm-scroller, .weft-surface");
  if (!box) return;
  let place: { offset: number; y: number } | null = null;
  let width = host.clientWidth;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const note = () => {
    timer = null;
    place = null;
    if (box.scrollTop < 40 || host.clientWidth !== width) return;
    const r = host.getBoundingClientRect();
    for (let y = r.top + 8; y < r.top + 140 && !place; y += 12) {
      for (let x = r.left + 28; x < r.left + 180 && !place; x += 24) {
        const offset = surface.getOffsetFromPoint(x, y);
        const at = offset === null ? null : surface.getRectForRange(offset, offset + 1);
        if (at) place = { offset: offset!, y: at.top - r.top };
      }
    }
  };
  const scroll = () => void (timer ??= setTimeout(note, 120));
  const ro = new ResizeObserver(() => {
    if (host.clientWidth === width) return;
    width = host.clientWidth;
    const keep = place;
    // While typing, the caret matters more, and followKeyboard brings that back.
    if (!keep || document.documentElement.hasAttribute("data-keyboard")) return;
    requestAnimationFrame(() => {
      if (!box.isConnected) return;
      surface.revealOffset(keep.offset);
      requestAnimationFrame(() => {
        if (!box.isConnected) return;
        const r = surface.getRectForRange(keep.offset, keep.offset + 1);
        if (r) box.scrollTop += r.top - host.getBoundingClientRect().top - keep.y;
      });
    });
  });
  ro.observe(host);
  box.addEventListener("scroll", scroll, { passive: true });
  return () => {
    if (timer) clearTimeout(timer);
    ro.disconnect();
    box.removeEventListener("scroll", scroll);
  };
}

function isVisible(surface: EditorSurfaceAdapter, offset: number): boolean {
  if (offset === 0) return true;
  const r = surface.getRectForRange(offset - 1, offset);
  return !!r && r.bottom > 0 && r.top < innerHeight;
}

export function Canvas({ onEngine }: { onEngine: (e: EngineName) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const [surface, setSurface] = useState<EditorSurfaceAdapter | null>(null);
  const engine = useStore((s) => s.settings.engine);
  const spellcheck = useStore((s) => s.settings.spellcheck);
  const inspectMode = useStore((s) => s.settings.inspectMode);
  const ready = useStore((s) => s.ready);

  useEffect(() => {
    if (!ready) return;
    let dead = false;
    let cleanup = () => {};
    void createSurface(engine).then((s) => {
      if (dead || !host.current) return;
      s.mount(host.current);
      store.surface = s;
      const offs = [bindSurface(s), s.onChange((text) => store.edit(text)), s.onCaretChange((c) => store.setCaret(c))];
      s.setSelection(Math.min(store.get().caret, s.getValue().length));
      setSurface(s);
      onEngine(s.engine);
      cleanup = () => {
        for (const off of offs) off();
        if (store.surface === s) store.surface = null;
        s.destroy();
      };
    });
    return () => {
      dead = true;
      cleanup();
      setSurface(null);
    };
  }, [engine, ready, onEngine]);

  useEffect(() => surface?.setSpellcheck(spellcheck), [surface, spellcheck]);
  const touch = useLayout() !== "float";
  // Tapping to inspect should not raise the keyboard over half the screen.
  useEffect(() => surface?.setKeyboard(!(touch && inspectMode)), [surface, touch, inspectMode]);
  useEffect(() => (surface && host.current ? keepPlace(surface, host.current) : undefined), [surface]);

  useEffect(() => (surface && host.current ? raiseWords(surface, host.current) : undefined), [surface]);

  // Option-hover peeks; a click in inspect mode, or an Option-click, pins.
  useEffect(() => {
    const el = host.current;
    if (!el || !surface) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let lastRun = 0;
    let point = { x: 0, y: 0 };

    const spanAt = (x: number, y: number) => {
      const offset = surface.getOffsetFromPoint(x, y);
      return offset === null ? -1 : findSpanIndex(store.active.spans, offset);
    };
    const probe = () => {
      timer = null;
      lastRun = performance.now();
      const i = spanAt(point.x, point.y);
      if (i >= 0) store.inspect(i, "peek");
    };
    const move = (e: MouseEvent) => {
      if (!e.altKey || e.buttons) return;
      const open = store.get().inspector;
      if (open && open.mode !== "peek") return;
      point = { x: e.clientX, y: e.clientY };
      if (open) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(probe, DWELL_MS);
      } else {
        timer ??= setTimeout(probe, Math.max(0, HOVER_MS - (performance.now() - lastRun)));
      }
    };
    const click = (e: MouseEvent) => {
      if (timer) clearTimeout(timer);
      timer = null;
      if (!e.altKey && !store.get().settings.inspectMode) return store.closeInspector();
      const i = spanAt(e.clientX, e.clientY);
      if (i >= 0) store.inspect(i, "pinned");
      else store.closeInspector();
    };
    const keyup = (e: KeyboardEvent) => {
      if (e.key !== "Alt") return;
      if (timer) clearTimeout(timer);
      timer = null;
      if (store.get().inspector?.mode === "peek" && !document.querySelector("[data-inspector]:hover")) store.closeInspector();
    };
    // Seen from the side, the page is only for looking at. A click lays it flat again, and does nothing else.
    const flat = (e: MouseEvent) => {
      if (!store.get().tilted) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.type === "click") store.tilt(false);
    };
    el.addEventListener("mousedown", flat, true);
    el.addEventListener("click", flat, true);
    el.addEventListener("mousemove", move);
    el.addEventListener("click", click);
    window.addEventListener("keyup", keyup);
    return () => {
      if (timer) clearTimeout(timer);
      el.removeEventListener("mousedown", flat, true);
      el.removeEventListener("click", flat, true);
      el.removeEventListener("mousemove", move);
      el.removeEventListener("click", click);
      window.removeEventListener("keyup", keyup);
    };
  }, [surface]);

  return (
    <div className={`pane relative min-h-0 min-w-0 flex-1 ${inspectMode ? "inspecting" : ""}`}>
      <div ref={host} className="absolute inset-0 isolate" data-canvas />
      <EmptyHint />
      {surface && <Inspector surface={surface} />}
    </div>
  );
}

function EmptyHint() {
  const empty = useStore((s) => s.ready && activeNode(s.loom).text === "");
  const touch = useLayout() !== "float";
  if (!empty) return null;
  return (
    <p className="pointer-events-none absolute inset-x-0 top-(--text-top) px-(--text-side) text-ink-3" style={{ font: "var(--text-size)/var(--text-line) var(--text-font)" }}>
      {touch ? "Tap Write and type an opening. Then tap Continue." : `Write an opening, then press ${keyLabel(commandKeys("generate"))} to continue it.`}
    </p>
  );
}
