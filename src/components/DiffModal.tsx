import { useEffect, useMemo, useRef, useState } from "react";
import { divergence } from "../loom/dag";
import { findSpanIndex } from "../loom/spans";
import type { LoomNode, TokenSpan } from "../loom/types";
import { store } from "../state/store";
import { useStore } from "../state/useStore";
import { percent, visibleToken } from "./format";
import { Icon } from "./Icon";
import { nodeName } from "./LoomRail";
import { Modal } from "./Modal";

type Metric = "entropy" | "surprise";
const value = (s: TokenSpan, m: Metric) => (m === "entropy" ? s.entropy : -s.chosenLogprob);
const H = 132;
const M = { l: 34, r: 14, t: 10, b: 20 };

/** Token boundary at or before the first differing character, so the diverging token shows whole. */
function forkPoint(a: LoomNode, b: LoomNode, chars: number): number {
  const start = (n: LoomNode) => {
    const i = findSpanIndex(n.spans, chars);
    return i >= 0 ? n.spans[i].start : chars;
  };
  return Math.min(start(a), start(b));
}

export function DiffModal() {
  const loom = useStore((s) => s.loom);
  const diff = useStore((s) => s.diff)!;
  const [metric, setMetric] = useState<Metric>("entropy");
  const [at, setAt] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const a = loom.nodes[diff.a];
  const b = loom.nodes[diff.b];
  useEffect(() => {
    if (!a || !b) store.closeDiff();
  }, [a, b]);
  const data = useMemo(() => {
    if (!a || !b) return null;
    const from = forkPoint(a, b, divergence(loom, a.id, b.id));
    const tail = (n: LoomNode) => n.spans.filter((s) => s.start >= from);
    return { from, spans: [tail(a), tail(b)] as [TokenSpan[], TokenSpan[]] };
  }, [loom, a, b]);
  if (!a || !b || !data) return null;
  const names = [nodeName(loom, a.id), nodeName(loom, b.id)];
  const same = data.from >= a.text.length && data.from >= b.text.length;

  return (
    <Modal label="Compare branches" onClose={() => store.closeDiff()} className="m-auto flex h-[min(760px,calc(100vh-48px))] w-[min(1080px,calc(100vw-48px))] max-w-none flex-col p-0 touch:h-dvh touch:max-h-none touch:w-screen touch:rounded-none touch:border-0">
      <header className="flex items-center gap-3 border-b border-line px-4 py-2.5 touch:py-1">
        <h2 className="text-[14px] font-semibold">Compare branches</h2>
        <span className="text-ink-3 tabular-nums">Part at character {data.from}</span>
        <button className="btn ml-auto px-1.5" onClick={() => store.closeDiff()} aria-label="Close comparison">
          <Icon name="close" />
        </button>
      </header>
      <section className="border-b border-line px-4 pt-2.5 pb-3">
        <div className="flex items-center gap-4">
          <div className="flex" role="group" aria-label="Measure">
            <button className="btn" aria-pressed={metric === "entropy"} onClick={() => setMetric("entropy")}>Entropy</button>
            <button className="btn" aria-pressed={metric === "surprise"} onClick={() => setMetric("surprise")}>Surprise</button>
          </div>
          {names.map((n, i) => (
            <span key={i} className="flex min-w-0 items-center gap-1.5 text-ink-2">
              <span className="h-0.5 w-4 shrink-0 rounded" style={{ background: `var(--series-${"ab"[i]})` }} />
              <span className="truncate">{n}</span>
            </span>
          ))}
          <button className="btn ml-auto" aria-pressed={table} onClick={() => setTable(!table)}>Table</button>
        </div>
        {table ? <Table spans={data.spans} names={names} /> : <Curves spans={data.spans} metric={metric} at={at} setAt={setAt} />}
      </section>
      <div className="grid min-h-0 flex-1 grid-cols-2 divide-x divide-line max-sm:grid-cols-1 max-sm:grid-rows-2 max-sm:divide-x-0 max-sm:divide-y">
        {[a, b].map((n, i) => (
          <Column key={n.id} node={n} name={names[i]} series={"ab"[i]} from={data.from} spans={data.spans[i]} metric={metric} at={at} setAt={setAt} />
        ))}
      </div>
      {same && <p className="border-t border-line px-4 py-2 text-ink-3">These branches hold the same text.</p>}
    </Modal>
  );
}

function Curves({ spans, metric, at, setAt }: { spans: [TokenSpan[], TokenSpan[]]; metric: Metric; at: number | null; setAt: (i: number | null) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(900);
  useEffect(() => {
    const ro = new ResizeObserver(([e]) => setW(e.contentRect.width));
    ro.observe(box.current!);
    return () => ro.disconnect();
  }, []);
  const n = Math.max(spans[0].length, spans[1].length);
  if (!n) return <div ref={box} className="grid h-[132px] place-items-center text-ink-3">Neither branch has scored tokens past the fork. Rescore to compare them.</div>;
  const max = Math.max(1, ...spans.flat().map((s) => value(s, metric)));
  const step = max > 8 ? 4 : max > 4 ? 2 : max > 2 ? 1 : 0.5;
  const top = Math.ceil(max / step) * step;
  const x = (i: number) => M.l + (n === 1 ? 0 : (i / (n - 1)) * (w - M.l - M.r));
  const y = (v: number) => H - M.b - (v / top) * (H - M.t - M.b);
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const xs = [0, ...[10, 20, 50, 100, 200, 500].filter((t) => n / t <= 8).slice(0, 1).flatMap((t) => Array.from({ length: Math.floor((n - 1) / t) }, (_, i) => (i + 1) * t))];
  const line = (s: TokenSpan[]) => s.map((t, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(value(t, metric)).toFixed(1)}`).join("");
  const i = at === null ? null : Math.min(at, n - 1);
  return (
    <div ref={box} className="relative mt-1.5">
      <svg
        width={w} height={H} className="block" role="img" tabIndex={0}
        aria-label={`${metric === "entropy" ? "Entropy" : "Surprise"} in nats per token after the fork, for both branches`}
        onPointerMove={(e) => {
          const px = e.clientX - e.currentTarget.getBoundingClientRect().left;
          setAt(Math.max(0, Math.min(n - 1, Math.round(((px - M.l) / (w - M.l - M.r)) * (n - 1)))));
        }}
        onPointerLeave={() => setAt(null)}
        onKeyDown={(e) => {
          if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
          e.preventDefault();
          setAt(Math.max(0, Math.min(n - 1, (at ?? -1) + (e.key === "ArrowRight" ? 1 : -1))));
        }}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line x1={M.l} x2={w - M.r} y1={y(t)} y2={y(t)} stroke="var(--line)" />
            <text x={M.l - 7} y={y(t) + 4} textAnchor="end" fontSize={11} fill="var(--ink-3)">{t}</text>
          </g>
        ))}
        {xs.map((t) => (
          <text key={t} x={x(t)} y={H - 4} textAnchor={t ? "middle" : "start"} fontSize={11} fill="var(--ink-3)">{t ? `+${t}` : w < 760 ? "fork" : "fork, nats per token"}</text>
        ))}
        {i !== null && <line x1={x(i)} x2={x(i)} y1={M.t} y2={H - M.b} stroke="var(--ink-3)" />}
        {spans.map((s, k) => <path key={k} d={line(s)} fill="none" stroke={`var(--series-${"ab"[k]})`} strokeWidth={2} strokeLinejoin="round" />)}
        {spans.map((s, k) => s.length === 1 && <circle key={k} cx={x(0)} cy={y(value(s[0], metric))} r={4} fill={`var(--series-${"ab"[k]})`} />)}
        {i !== null && spans.map((s, k) => s[i] && <circle key={k} cx={x(i)} cy={y(value(s[i], metric))} r={4.5} fill={`var(--series-${"ab"[k]})`} stroke="var(--raised)" strokeWidth={2} />)}
      </svg>
      {i !== null && (
        <div className="pop pointer-events-none absolute top-1 z-10 px-2.5 py-1.5 tabular-nums" style={x(i) > w / 2 ? { right: w - x(i) + 10 } : { left: x(i) + 10 }}>
          <div className="text-[11.5px] text-ink-3">Token +{i}</div>
          {spans.map((s, k) => (
            <div key={k} className="flex items-center gap-2">
              <span className="h-0.5 w-3 rounded" style={{ background: `var(--series-${"ab"[k]})` }} />
              <span className="font-semibold">{s[i] ? value(s[i], metric).toFixed(2) : "\u2013"}</span>
              <span className="max-w-[160px] truncate font-mono text-[12px] text-ink-2">{s[i] ? visibleToken(s[i].text) : "ended"}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Table({ spans, names }: { spans: [TokenSpan[], TokenSpan[]]; names: string[] }) {
  const n = Math.max(spans[0].length, spans[1].length);
  return (
    <div className="mt-1.5 h-[132px] overflow-auto">
      <table className="w-full text-left tabular-nums">
        <thead className="sticky top-0 bg-raised text-[11.5px] text-ink-3">
          <tr>
            <th className="font-normal">Token</th>
            {names.map((name, i) => (
              <th key={i} colSpan={3} className="font-normal">{name}: token, probability, entropy</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {Array.from({ length: n }, (_, i) => (
            <tr key={i} className="border-t border-line">
              <td className="text-ink-3">+{i}</td>
              {spans.map((s, k) => [
                <td key={`${k}t`} className="font-mono text-[12px]">{s[i] ? visibleToken(s[i].text) : ""}</td>,
                <td key={`${k}p`}>{s[i] ? percent(s[i].chosenProb) : ""}</td>,
                <td key={`${k}e`}>{s[i] ? s[i].entropy.toFixed(2) : ""}</td>,
              ])}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function Column({ node, name, series, from, spans, metric, at, setAt }: { node: LoomNode; name: string; series: string; from: number; spans: TokenSpan[]; metric: Metric; at: number | null; setAt: (i: number | null) => void }) {
  const lead = node.text.slice(Math.max(0, from - 140), from);
  const tail = spans.length ? node.text.slice(spans[spans.length - 1].end) : node.text.slice(from);
  const strength = (s: TokenSpan) => Math.min(1, value(s, metric) / (metric === "entropy" ? 2.4 : 5)) * 34;
  return (
    <article className="flex min-h-0 min-w-0 flex-col" aria-label={name}>
      <header className="flex items-center gap-2 px-4 pt-3">
        <span className="h-0.5 w-4 shrink-0 rounded" style={{ background: `var(--series-${series})` }} />
        <h3 className="min-w-0 truncate font-medium">{name}</h3>
        <button className="btn ml-auto" onClick={() => { store.closeDiff(); store.activate(node.id, from); }}>Open</button>
      </header>
      <p className="min-h-0 flex-1 overflow-y-auto px-4 pt-1 pb-6 whitespace-pre-wrap" style={{ font: "15.5px/1.7 var(--text-font)" }} onPointerLeave={() => setAt(null)}>
        <span className="text-ink-3">{from > 140 && "\u2026"}{lead}</span>
        {spans.map((s, i) => (
          <span
            key={s.start}
            onPointerEnter={() => setAt(i)}
            style={{ background: `color-mix(in oklab, var(--series-${series}) ${strength(s).toFixed(0)}%, transparent)`, boxShadow: i === at ? `0 0 0 2px var(--series-${series})` : undefined, borderRadius: 2 }}
          >
            {s.text}
          </span>
        ))}
        <span className="text-ink-2">{tail}</span>
      </p>
    </article>
  );
}
