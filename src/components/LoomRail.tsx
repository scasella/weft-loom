import { useEffect, useMemo, useRef, useState } from "react";
import { getNode, meanEntropy, pathToRoot } from "../loom/dag";
import { heatStep, layoutThreads, type Thread } from "../loom/layout";
import type { Loom } from "../loom/types";
import { store } from "../state/store";
import { useStore } from "../state/useStore";
import { snippet } from "./format";
import { Icon } from "./Icon";

const LANE = 26;
const PAD = 22;

export const nodeName = (loom: Loom, id: string): string => {
  const n = getNode(loom, id);
  return n.meta.label || snippet(n.text.slice(n.forkCharOffset ?? 0), 26) || "Empty branch";
};

export function LoomRail() {
  const loom = useStore((s) => s.loom);
  const streaming = useStore((s) => s.streaming);
  const box = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 264, h: 400 });
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const [hover, setHover] = useState<string | null>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
  const fingers = useRef(new Map<number, { x: number; y: number }>());

  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);

  const longest = Math.max(...Object.values(loom.nodes).map((n) => n.text.length), 1);
  const { threads, lanes, extent } = useMemo(() => layoutThreads(loom, longest * 0.035 + 1), [loom, longest]);
  const scale = (size.h - PAD * 2) / extent;
  // Few branches spread out; many shrink to fit, down to a readable minimum.
  const lane = Math.max(12, Math.min(LANE * 1.6, (size.w - PAD * 2) / Math.max(1, lanes - 1)));
  const X = (l: number) => PAD + l * lane;
  const Y = (o: number) => PAD + o * scale;
  const path = useMemo(() => new Set(pathToRoot(loom, loom.activeId)), [loom]);
  const byId = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads]);
  /** On the active path, a parent is only "live" down to where the next branch leaves it. */
  const liveTo = (t: Thread) => {
    const next = getNode(loom, t.id).childrenIds.find((c) => path.has(c));
    return next ? byId.get(next)!.from : t.to;
  };

  useEffect(() => {
    const el = box.current!;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = e.clientX - r.left;
      const py = e.clientY - r.top;
      setView((v) => {
        if (!e.ctrlKey && !e.metaKey) return { ...v, x: v.x - e.deltaX, y: v.y - e.deltaY };
        const k = Math.max(0.4, Math.min(8, v.k * Math.exp(-e.deltaY * 0.01)));
        return { k, x: px - ((px - v.x) * k) / v.k, y: py - ((py - v.y) * k) / v.k };
      });
    };
    el.addEventListener("wheel", wheel, { passive: false });
    return () => el.removeEventListener("wheel", wheel);
  }, []);

  const zoom = (f: number) => setView((v) => {
    const k = Math.max(0.4, Math.min(8, v.k * f));
    return { k, x: size.w / 2 - ((size.w / 2 - v.x) * k) / v.k, y: size.h / 2 - ((size.h / 2 - v.y) * k) / v.k };
  });
  const open = (id: string, compare: boolean) => {
    if (drag.current?.moved) return;
    if (compare && id !== loom.activeId) store.openDiff(loom.activeId, id);
    else store.activate(id, getNode(loom, id).forkCharOffset ?? getNode(loom, id).text.length);
  };

  return (
    <>
    <button className="absolute inset-0 z-20 bg-black/25 md:hidden" onClick={() => store.settings({ railOpen: false })} aria-label="Close Loom Rail" tabIndex={-1} />
    <aside className="flex w-[264px] shrink-0 flex-col border-l border-line bg-chrome max-md:absolute max-md:inset-y-0 max-md:right-0 max-md:z-20 max-md:shadow-pop dock:grid dock:w-1/2 dock:grid-cols-[minmax(0,1fr)_208px] dock:grid-rows-[auto_minmax(0,1fr)]" aria-label="Loom Rail">
      <div className="flex h-9 items-center px-3 touch:h-11 dock:col-span-2">
        <h2 className="font-medium">{threads.length === 1 ? "1 branch" : `${threads.length} branches`}</h2>
        <div className="ml-auto flex">
          <button className="btn px-2" onClick={() => zoom(1 / 1.4)} aria-label="Zoom out">{"\u2212"}</button>
          <button className="btn px-2" onClick={() => zoom(1.4)} aria-label="Zoom in">+</button>
          <button className="btn px-1.5" onClick={() => setView({ x: 0, y: 0, k: 1 })} aria-label="Fit to view" title="Fit to view">
            <Icon name="fit" size={13} />
          </button>
        </div>
      </div>
      <div
        ref={box}
        className="relative min-h-0 flex-1 cursor-grab touch-none overflow-hidden active:cursor-grabbing"
        onPointerDown={(e) => {
          fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          drag.current = { x: e.clientX, y: e.clientY, moved: fingers.current.size > 1 };
        }}
        onPointerUp={(e) => fingers.current.delete(e.pointerId)}
        onPointerCancel={(e) => fingers.current.delete(e.pointerId)}
        onPointerLeave={(e) => fingers.current.delete(e.pointerId)}
        onPointerMove={(e) => {
          const d = drag.current;
          const others = [...fingers.current].filter(([id]) => id !== e.pointerId);
          const was = fingers.current.get(e.pointerId);
          if (was && others.length) {
            // Pinch: zoom about the finger that is not moving.
            const still = others[0][1];
            const f = Math.hypot(e.clientX - still.x, e.clientY - still.y) / Math.max(1, Math.hypot(was.x - still.x, was.y - still.y));
            fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
            const r = box.current!.getBoundingClientRect();
            setView((v) => {
              const k = Math.max(0.4, Math.min(8, v.k * f));
              return { k, x: still.x - r.left - ((still.x - r.left - v.x) * k) / v.k, y: still.y - r.top - ((still.y - r.top - v.y) * k) / v.k };
            });
            return;
          }
          if (was) fingers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
          if (!d || !e.buttons) return;
          const dx = e.clientX - d.x;
          const dy = e.clientY - d.y;
          if (!d.moved && Math.hypot(dx, dy) < (e.pointerType === "touch" ? 9 : 4)) return;
          drag.current = { x: e.clientX, y: e.clientY, moved: true };
          setView((v) => ({ ...v, x: v.x + dx, y: v.y + dy }));
        }}
      >
        <svg width={size.w} height={size.h} role="tree" aria-label="Branches">
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`}>
            {threads.map((t) => {
              const on = path.has(t.id);
              const x = X(t.lane);
              const isActive = t.id === loom.activeId;
              const live = on ? Y(liveTo(t)) : 0;
              const node = getNode(loom, t.id);
              const curve = t.parentId !== null ? `M${X(t.parentLane)} ${Y(t.from) - 5}C${X(t.parentLane)} ${Y(t.from) + 5} ${x} ${Y(t.from) - 5} ${x} ${Y(t.from) + 6}` : "";
              const mean = meanEntropy(node);
              return (
                <g key={t.id} opacity={on || hover === t.id ? 1 : 0.72}>
                  {on && <path d={`${curve || `M${x} ${Y(t.from)}`}L${x} ${live}`} fill="none" stroke="var(--accent)" strokeWidth={9} strokeOpacity={0.18} strokeLinecap="round" />}
                  {curve && <path d={curve} fill="none" stroke={on ? "var(--accent)" : "var(--ink-3)"} strokeWidth={1.4} />}
                  {t.bins.map((b, i) => {
                    const h = heatStep(b.entropy);
                    const y0 = Math.max(Y(b.from), t.parentId === null ? -Infinity : Y(t.from) + 6);
                    if (Y(b.to) <= y0) return null;
                    return <line key={i} x1={x} x2={x} y1={y0} y2={Y(b.to)} stroke={h === null ? "var(--ink-3)" : `var(--heat-${h})`} strokeWidth={h === null ? 1.5 : 4} strokeDasharray={h === null ? "2 3" : undefined} />;
                  })}
                  <circle cx={x} cy={Y(t.to) + 1} r={isActive ? 6 : 4.5} fill={mean === null ? "var(--chrome)" : `var(--heat-${heatStep(mean)})`} stroke={isActive ? "var(--accent)" : "var(--ink-3)"} strokeWidth={isActive ? 2.5 : 1.2} className={streaming.has(t.id) ? "streaming-dot" : undefined} />
                  {node.meta.pinned && <circle cx={x} cy={Y(t.to) + 1} r={1.6} fill="var(--ink)" />}
                  <path
                    d={`${curve || `M${x} ${Y(t.from)}`}L${x} ${Y(t.to) + 8}`}
                    fill="none" stroke="transparent" strokeWidth={Math.min(24, lane)} strokeLinecap="round" pointerEvents="stroke" className="cursor-pointer outline-none focus-visible:stroke-[var(--accent-wash)]"
                    role="treeitem" tabIndex={0} aria-selected={isActive} aria-level={pathToRoot(loom, t.id).length} data-node={t.id}
                    aria-label={`${nodeName(loom, t.id)}, ${node.spans.length} tokens${mean === null ? "" : `, mean entropy ${mean.toFixed(2)} nats`}`}
                    onClick={(e) => open(t.id, e.shiftKey)}
                    onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), (drag.current = null), open(t.id, e.shiftKey))}
                    onPointerEnter={(e) => e.pointerType !== "touch" && setHover(t.id)} onPointerLeave={() => setHover(null)} onFocus={(e) => e.currentTarget.matches(":focus-visible") && setHover(t.id)} onBlur={() => setHover(null)}
                  />
                </g>
              );
            })}
          </g>
        </svg>
      </div>
      <NodeCard loom={loom} id={hover && loom.nodes[hover] ? hover : loom.activeId} hovering={hover !== null && hover !== loom.activeId} />
    </aside>
    </>
  );
}

function NodeCard({ loom, id, hovering }: { loom: Loom; id: string; hovering: boolean }) {
  const n = getNode(loom, id);
  const mean = meanEntropy(n);
  const own = snippet(n.text.slice(n.forkCharOffset ?? 0), 110);
  return (
    <div className="h-[158px] shrink-0 border-t border-line px-3 py-2.5 touch:h-auto dock:overflow-y-auto dock:border-t-0 dock:border-l" data-testid="node-card">
      {hovering ? (
        <p className="truncate font-medium">{nodeName(loom, id)}</p>
      ) : (
        <input
          key={id}
          className="-mx-1 w-full truncate rounded bg-transparent px-1 font-medium placeholder:text-ink-2 hover:bg-hover"
          defaultValue={n.meta.label ?? ""}
          placeholder={nodeName(loom, id)}
          aria-label="Branch name"
          onBlur={(e) => e.target.value !== (n.meta.label ?? "") && store.patchMeta(id, { label: e.target.value.trim() || undefined })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      )}
      <p className="mt-0.5 text-[11.5px] text-ink-3 tabular-nums">
        {n.spans.length} tokens{mean !== null && `, mean entropy ${mean.toFixed(2)} nats`}
        {n.meta.dirty && ", edited"}
      </p>
      <p className="mt-1 line-clamp-2 text-ink-2 dock:line-clamp-5">{own || "Nothing written yet."}</p>
      {hovering ? (
        <p className="mt-1.5 text-[11.5px] text-ink-3">Click to open, Shift-click to compare</p>
      ) : (
        <div className="mt-1 -ml-2 flex flex-wrap">
          <button className="btn" aria-pressed={!!n.meta.pinned} onClick={() => store.patchMeta(id, { pinned: !n.meta.pinned })}>
            <Icon name="pin" size={13} />
            {n.meta.pinned ? "Pinned" : "Pin"}
          </button>
          <button className="btn" disabled={n.parentId === null} onClick={() => n.parentId && store.openDiff(id, n.parentId)}>
            <Icon name="compare" size={13} />
            Compare
          </button>
          <button className="btn ml-auto px-1.5" disabled={n.parentId === null} onClick={() => store.deleteBranch(id)} aria-label="Delete branch" title="Delete branch">
            <Icon name="trash" size={13} />
          </button>
        </div>
      )}
    </div>
  );
}
