import { useEffect, useMemo, useRef, useState } from "react";
import { getNode, meanEntropy, pathToRoot } from "../loom/dag";
import { heatStep, layoutThreads, type Thread } from "../loom/layout";
import type { Loom } from "../loom/types";
import { store } from "../state/store";
import { useStore } from "../state/useStore";
import { snippet } from "./format";
import { Icon } from "./Icon";

const LANE = 30;
const PAD = 26;
const BEND = 11;

export const nodeName = (loom: Loom, id: string): string => {
  const n = getNode(loom, id);
  return n.meta.label || snippet(n.text.slice(n.forkCharOffset ?? 0), 26) || "Empty branch";
};

/** Round: dark where it turns away from the sun, with a line of light where it faces it */
function Cord({ d, wide, colour, dim }: { d: string; wide: number; colour: string; dim: string }) {
  return (
    <>
      <path d={d} stroke={dim} strokeWidth={wide} />
      <path d={d} stroke={colour} strokeWidth={wide * 0.74} transform={`translate(${-wide * 0.1} ${-wide * 0.1})`} />
      <path d={d} stroke="var(--cord-lit)" strokeWidth={wide * 0.26} transform={`translate(${-wide * 0.2} ${-wide * 0.2})`} />
    </>
  );
}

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
  const lane = Math.max(14, Math.min(LANE * 1.8, (size.w - PAD * 2) / Math.max(1, lanes - 1)));
  const X = (l: number) => PAD + l * lane;
  const Y = (o: number) => PAD + o * scale;
  const path = useMemo(() => new Set(pathToRoot(loom, loom.activeId)), [loom]);
  const byId = useMemo(() => new Map(threads.map((t) => [t.id, t])), [threads]);
  /** Out of the parent's side and round one bend, like a cord laid in a groove */
  const cord = (t: Thread) => {
    if (t.parentId === null) return `M${X(t.lane)} ${Y(t.from)}`;
    const y = Y(t.from);
    const x = X(t.lane);
    return `M${X(t.parentLane)} ${y}H${x - BEND}Q${x} ${y} ${x} ${y + BEND}`;
  };
  const whole = (t: Thread) => `${cord(t)}L${X(t.lane)} ${Y(t.to)}`;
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
    <button className="fixed inset-0 z-20 hidden bg-black/25 narrow:block" onClick={() => store.settings({ railOpen: false })} aria-label="Close Loom Rail" tabIndex={-1} />
    <aside className="flex w-[clamp(272px,27vw,400px)] shrink-0 flex-col narrow:pop narrow:fixed narrow:inset-y-2 narrow:right-2 narrow:z-20 narrow:w-[300px] halves:grid dock:w-1/2 dock:grid-cols-[minmax(0,1fr)_220px] halves:grid-rows-[auto_minmax(0,1fr)] stack:w-full stack:min-h-0 stack:flex-1 stack:grid-cols-[minmax(0,1fr)_260px] typing:stack:hidden" aria-label="Loom Rail">
      <div className="flex h-11 items-center pr-3 pl-5 halves:col-span-2">
        <h2 className="text-[15px] font-semibold">{threads.length === 1 ? "1 branch" : `${threads.length} branches`}</h2>
        <div className="ml-auto flex">
          <button className="btn px-2.5" onClick={() => zoom(1 / 1.4)} aria-label="Zoom out">{"\u2212"}</button>
          <button className="btn px-2.5" onClick={() => zoom(1.4)} aria-label="Zoom in">+</button>
          <button className="btn px-2" onClick={() => setView({ x: 0, y: 0, k: 1 })} aria-label="Fit to view" title="Fit to view">
            <Icon name="fit" size={15} />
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
          <defs>
            <radialGradient id="peg" cx="0.36" cy="0.32" r="0.75"><stop offset="0.15" stopColor="#fff" /><stop offset="0.5" stopColor="#f0eeec" /><stop offset="0.85" stopColor="#c6c6ca" /><stop offset="1" stopColor="#a5a7ad" /></radialGradient>
            <radialGradient id="peg-on" cx="0.36" cy="0.32" r="0.75"><stop offset="0" stopColor="#8fabff" /><stop offset="0.3" stopColor="#3f69f3" /><stop offset="0.6" stopColor="#2f5cf0" /><stop offset="1" stopColor="#17349c" /></radialGradient>
          </defs>
          <g transform={`translate(${view.x} ${view.y}) scale(${view.k})`} strokeLinecap="round" strokeLinejoin="round" fill="none">
            {/* Shadows first, so that no cord casts one over another */}
            {threads.map((t) => <path key={t.id} d={whole(t)} stroke="var(--cast)" strokeWidth={5.5} transform="translate(3.2 3)" />)}
            {threads.map((t) => {
              const r = t.id === loom.activeId ? 8 : 6.5;
              return <path key={t.id} d={`M${X(t.lane) + 1} ${Y(t.to) + 1}l4.5 4.5`} stroke="var(--cast)" strokeWidth={r * 2 - 1} />;
            })}
            {/* The youngest first: a branch comes out from under the cord it left, and the open path lies on top. */}
            {[...threads.filter((t) => path.has(t.id)), ...threads.filter((t) => !path.has(t.id))].reverse().map((t) => {
              const on = path.has(t.id);
              const x = X(t.lane);
              const live = `${cord(t)}L${x} ${on ? Y(liveTo(t)) : 0}`;
              return (
                <g key={t.id}>
                  {(!on || liveTo(t) < t.to) && <Cord d={whole(t)} wide={5} colour={hover === t.id ? "var(--ink)" : "var(--cord)"} dim="var(--cord-dim)" />}
                  {on && <Cord d={live} wide={6} colour="#2f5cf0" dim="#1f3fae" />}
                  {/* Knots, thicker where the model was less sure */}
                  {t.bins.map((b, i) => {
                    const h = heatStep(b.entropy);
                    const y0 = Math.max(Y(b.from), t.parentId === null ? -Infinity : Y(t.from) + BEND);
                    if (h === null || h < 3 || Y(b.to) - y0 < 1) return null;
                    const mid = (y0 + Y(b.to)) / 2;
                    const half = Math.max(0.1, (Y(b.to) - y0) / 2 - 2);
                    return <Cord key={i} d={`M${x} ${mid - half}V${mid + half}`} wide={2.5 + h * 1.6} colour="var(--knot)" dim="var(--clay)" />;
                  })}
                </g>
              );
            })}
            {threads.map((t) => {
              const x = X(t.lane);
              const isActive = t.id === loom.activeId;
              const node = getNode(loom, t.id);
              const mean = meanEntropy(node);
              return (
                <g key={t.id}>
                  <circle cx={x} cy={Y(t.to)} r={isActive ? 8 : 6.5} fill={`url(#peg${isActive ? "-on" : ""})`} className={streaming.has(t.id) ? "streaming-dot" : undefined} />
                  {node.meta.pinned && <circle cx={x} cy={Y(t.to)} r={2.2} fill={isActive ? "#fff" : "#17191c"} />}
                  <path
                    d={`${t.parentId !== null ? cord(t) : `M${x} ${Y(t.from)}`}L${x} ${Y(t.to) + 8}`}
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
    <div className="flex h-[176px] shrink-0 flex-col px-5 pt-2 pb-3 touch:h-auto halves:overflow-y-auto halves:pt-0 halves:pr-4 halves:pl-2" data-testid="node-card">
      {hovering ? (
        <p className="truncate text-[17px] font-semibold">{nodeName(loom, id)}</p>
      ) : (
        <input
          key={id}
          className="-mx-1.5 w-[calc(100%+12px)] shrink-0 truncate rounded-lg bg-transparent px-1.5 text-[17px] font-semibold placeholder:text-ink hover:bg-hover touch:h-9"
          defaultValue={n.meta.label ?? ""}
          placeholder={nodeName(loom, id)}
          aria-label="Branch name"
          onBlur={(e) => e.target.value !== (n.meta.label ?? "") && store.patchMeta(id, { label: e.target.value.trim() || undefined })}
          onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
        />
      )}
      <p className="mt-0.5 text-[13px] text-ink-2 tabular-nums">
        {n.spans.length} tokens{mean !== null && `, mean entropy ${mean.toFixed(2)} nats`}
        {n.meta.dirty && ", edited"}
      </p>
      <p className="mt-1 line-clamp-2 text-ink-2 halves:line-clamp-4">{own || "Nothing written yet."}</p>
      {hovering ? (
        <p className="mt-auto text-[13px] text-ink-3">Click to open, Shift-click to compare</p>
      ) : (
        <div className="mt-auto flex flex-wrap items-center pt-2">
          <button className="key mr-1.5 h-9 px-4 touch:h-10" disabled={n.parentId === null} onClick={() => n.parentId && store.openDiff(id, n.parentId)}>
            Compare
          </button>
          <button className="btn btn-sunk px-2" aria-pressed={!!n.meta.pinned} onClick={() => store.patchMeta(id, { pinned: !n.meta.pinned })} aria-label={n.meta.pinned ? "Unpin branch" : "Pin branch"} title={n.meta.pinned ? "Pinned" : "Pin"}>
            <Icon name="pin" size={16} />
          </button>
          <button className="btn ml-auto px-2" disabled={n.parentId === null} onClick={() => store.deleteBranch(id)} aria-label="Delete branch" title="Delete branch">
            <Icon name="trash" size={16} />
          </button>
        </div>
      )}
    </div>
  );
}
