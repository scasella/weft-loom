import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EditorSurfaceAdapter } from "../engine/types";
import { isEntropyExact, NATS_TO_BITS } from "../loom/math";
import type { TokenSpan } from "../loom/types";
import { store } from "../state/store";
import { useStore } from "../state/useStore";
import { commandKeys } from "./commands";
import { keyLabel, percent, signed, visibleToken } from "./format";
import { Icon } from "./Icon";

const WIDTH = 324;
const SOURCE = { model: "Model", "human-rescored": "Human", "human-spliced": "Spliced" } as const;

export function Inspector({ surface }: { surface: EditorSurfaceAdapter }) {
  const inspector = useStore((s) => s.inspector);
  const node = useStore((s) => (s.inspector ? s.loom.nodes[s.inspector.nodeId] : undefined));
  const span = inspector ? node?.spans[inspector.spanIndex] : undefined;
  if (!inspector || !node || !span) return null;
  return <Popover key={node.id} surface={surface} nodeId={node.id} span={span} mode={inspector.mode} textLength={node.text.length} />;
}

function Popover({ surface, nodeId, span, mode, textLength }: { surface: EditorSurfaceAdapter; nodeId: string; span: TokenSpan; mode: "peek" | "pinned" | "paused"; textLength: number }) {
  const box = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLOListElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; maxHeight: number } | null>(null);
  const [pick, setPick] = useState(0);
  const pinned = mode !== "peek";

  useLayoutEffect(() => {
    const place = () => {
      const r = surface.getRectForRange(span.start, span.end);
      const el = box.current;
      if (!r || !el) return;
      // Never cover the token itself: take the side where it fits, or the roomier side with a shorter list.
      const natural = Math.min(560, el.offsetHeight + (list.current ? list.current.scrollHeight - list.current.clientHeight : 0));
      const below = innerHeight - r.bottom - 14;
      const above = r.top - 14;
      const down = natural <= below || below >= above;
      const maxHeight = Math.min(natural, down ? below : above);
      setPos({ left: Math.max(8, Math.min(innerWidth - WIDTH - 8, r.left - 12)), top: down ? r.bottom + 6 : r.top - 6 - maxHeight, maxHeight });
    };
    // A pause happens at the end of the text: scroll so the popover opens below it, not over it.
    if (pinned) surface.revealOffset(span.end, mode === "paused" ? 440 : undefined);
    place();
    window.addEventListener("resize", place);
    document.addEventListener("scroll", place, true);
    return () => {
      window.removeEventListener("resize", place);
      document.removeEventListener("scroll", place, true);
    };
  }, [surface, span.start, span.end, span.topK.length, pinned, mode]);

  const chosenAt = span.topK.findIndex((c) => (c.tokenId !== undefined && span.tokenId !== undefined ? c.tokenId === span.tokenId : c.token === span.text));
  useEffect(() => {
    setPick(chosenAt === 0 && span.topK.length > 1 ? 1 : 0);
  }, [span.start, chosenAt, span.topK.length]);
  useEffect(() => {
    if (pinned) box.current?.focus({ preventScroll: true });
  }, [pinned, span.start]);

  const close = () => {
    store.closeInspector();
    surface.focus();
  };
  const choose = (i: number) => {
    const c = span.topK[i];
    if (!c) return;
    // Choosing the token that is already there means "keep it".
    if (i === chosenAt) return mode === "paused" ? store.generate() : close();
    if (c.token) store.splice(nodeId, span.index, c);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return;
    const n = span.topK.length;
    if (e.key === "Escape") close();
    else if (e.key === "ArrowDown") setPick((p) => (p + 1) % n);
    else if (e.key === "ArrowUp") setPick((p) => (p - 1 + n) % n);
    else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
      const next = span.index + (e.key === "ArrowRight" ? 1 : -1);
      if (store.active.spans[next]) store.inspect(next, "pinned");
    } else if (e.key === "Enter" && e.target === box.current) choose(pick);
    else if (/^[1-9]$/.test(e.key)) choose(Number(e.key) - 1);
    else if (e.key.toLowerCase() === "f") void store.forkStorm({ nodeId, spanIndex: span.index });
    else return;
    e.preventDefault();
    e.stopPropagation();
  };

  const exact = isEntropyExact(span.residual);
  const maxP = Math.max(...span.topK.map((c) => c.prob), 1e-9);
  const atEnd = span.end === textLength;

  return (
    <div
      ref={box}
      data-inspector
      data-mode={mode}
      role="dialog"
      aria-label={`Token ${visibleToken(span.text)}`}
      tabIndex={-1}
      onKeyDown={onKeyDown}
      onMouseEnter={() => mode === "peek" && store.inspect(span.index, "peek")}
      className="pop fixed z-30 flex flex-col outline-none"
      style={{ width: WIDTH, left: pos?.left ?? 0, top: pos?.top ?? 0, maxHeight: pos?.maxHeight, opacity: pos ? 1 : 0 }}
    >
      {mode === "paused" && (
        <div className="flex items-center gap-2 rounded-t-lg border-b border-line bg-accent-wash px-3 py-1.5 text-accent">
          <Icon name="pause" size={13} />
          <span className="font-medium">Paused at a fork</span>
        </div>
      )}
      <div className="px-3 pt-2.5 pb-2">
        <div className="flex items-baseline gap-2">
          <span className="min-w-0 truncate font-mono text-[15px] font-semibold" title={JSON.stringify(span.text)}>
            {visibleToken(span.text)}
          </span>
          <span className="ml-auto text-[15px] font-semibold tabular-nums" data-testid="chosen-prob">
            {span.chosenIsBound && "\u2264\u2009"}
            {percent(span.chosenProb)}
          </span>
        </div>
        <dl className="mt-2 grid grid-cols-3 gap-x-3 gap-y-1.5 tabular-nums">
          <Stat label="Logprob" value={`${span.chosenIsBound ? "\u2264 " : ""}${span.chosenLogprob.toFixed(3)}`} />
          <Stat
            label="Entropy"
            value={`${exact ? "" : "\u2265 "}${span.entropy.toFixed(2)} nats`}
            sub={`${exact ? "" : "\u2265 "}${(span.entropy * NATS_TO_BITS).toFixed(2)} bits`}
            title={exact ? "Exact: the listed candidates cover the whole distribution" : `Lower bound: ${percent(span.residual)} of the probability is outside the top ${span.topK.length}`}
          />
          <Stat label="Top-2 margin" value={percent(span.top1Top2Margin)} sub={exact ? "tail ~0%" : `tail ${percent(span.residual)}`} />
        </dl>
        <p className="mt-1.5 text-[11.5px] text-ink-3 tabular-nums">
          {SOURCE[span.source]} token, chars {span.start}
          {"\u2013"}
          {span.end}, {new TextEncoder().encode(span.text).length} bytes{span.tokenId !== undefined && `, id ${span.tokenId}`}
        </p>
      </div>

      {span.topK.length > 0 ? (
        <ol ref={list} className="min-h-0 overflow-y-auto border-t border-line py-1" aria-label="Alternatives">
          {span.topK.map((c, i) => (
            <li key={`${c.tokenId ?? ""}:${c.token}:${i}`}>
              <button
                onClick={() => choose(i)}
                onMouseMove={() => pick !== i && setPick(i)}
                disabled={!c.token}
                tabIndex={-1}
                aria-current={i === chosenAt || undefined}
                data-alt={i === chosenAt ? "chosen" : "other"}
                className={`relative flex h-[26px] w-full items-center gap-2 px-3 text-left tabular-nums ${i === pick && pinned ? "bg-hover" : "hover:bg-hover"}`}
              >
                <span className="w-3 shrink-0 text-right text-[11px] text-ink-3">{i < 9 ? i + 1 : ""}</span>
                <span className={`min-w-0 flex-1 truncate font-mono text-[12.5px] ${i === chosenAt ? "font-semibold text-accent" : ""}`}>{c.token ? visibleToken(c.token) : <span className="font-sans text-ink-3">end of text</span>}</span>
                <span className="h-[5px] w-[64px] shrink-0 overflow-hidden rounded-full bg-hover" aria-hidden="true">
                  <span className="block h-full rounded-full" style={{ width: `${Math.max(2, (c.prob / maxP) * 100)}%`, background: i === chosenAt ? "var(--accent)" : "var(--ink-3)" }} />
                </span>
                <span className="w-[46px] shrink-0 text-right text-[12px]">{percent(c.prob)}</span>
                <span className="w-[38px] shrink-0 text-right text-[11.5px] text-ink-3" title="Logprob difference from the chosen token">
                  {i === chosenAt ? <Icon name="check" size={12} /> : signed(c.logprob - span.chosenLogprob)}
                </span>
              </button>
            </li>
          ))}
          {chosenAt < 0 && <li className="px-3 py-1 text-[11.5px] text-ink-3">The chosen token is outside the top {span.topK.length}.</li>}
        </ol>
      ) : (
        <p className="border-t border-line px-3 py-2 text-ink-3">The server returned no alternatives for this token.</p>
      )}

      <div className="flex items-center gap-1 border-t border-line p-1.5">
        {(mode === "paused" || atEnd) && (
          <button className="btn bg-accent! text-accent-ink! hover:opacity-90" onClick={() => store.generate()} title={keyLabel(commandKeys("generate"))}>
            {mode === "paused" ? "Accept and continue" : "Continue"}
          </button>
        )}
        <button className="btn" onClick={() => void store.forkStorm({ nodeId, spanIndex: span.index })} title="F">
          <Icon name="fork" size={13} />
          Fork top 3
        </button>
        <button className="btn ml-auto px-1.5" onClick={close} aria-label="Close inspector" title="Esc">
          <Icon name="close" size={13} />
        </button>
      </div>
    </div>
  );
}

function Stat({ label, value, sub, title }: { label: string; value: string; sub?: string; title?: string }) {
  return (
    <div title={title}>
      <dt className="text-[11.5px] text-ink-3">{label}</dt>
      <dd>{value}</dd>
      {sub && <dd className="text-[11.5px] text-ink-3">{sub}</dd>}
    </div>
  );
}
