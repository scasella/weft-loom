import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { EditorSurfaceAdapter } from "../engine/types";
import { isEntropyExact, NATS_TO_BITS } from "../loom/math";
import type { TokenSpan } from "../loom/types";
import { store } from "../state/store";
import { useStore } from "../state/useStore";
import { commandKeys } from "./commands";
import { keyLabel, percent, signed, visibleToken } from "./format";
import { Icon } from "./Icon";
import { isTouch, useHingeY, useLayout } from "./layout";

const WIDTH = 372;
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
  const [pos, setPos] = useState<{ left: number; top: number; width?: number; height?: number; maxHeight?: number } | null>(null);
  const layout = useLayout();
  const hinge = useHingeY();
  const [pick, setPick] = useState(0);
  const pinned = mode !== "peek";

  useLayoutEffect(() => {
    if (layout !== "float") {
      const el = box.current!;
      const place = () => {
        const all = document.querySelector("[data-panes]")!.getBoundingClientRect();
        if (layout === "dock") return setPos({ left: all.left + all.width / 2, top: all.top, width: all.width / 2, height: all.height });
        if (layout === "stack") return setPos({ left: 0, top: hinge, width: all.width, height: all.bottom - hinge });
        const maxHeight = Math.round(all.height * 0.74);
        const height = Math.min(maxHeight, el.scrollHeight + (list.current ? list.current.scrollHeight - list.current.clientHeight : 0) + 2);
        setPos({ left: all.left, top: all.bottom - height, width: all.width, height });
        return all.bottom - height;
      };
      const top = place() ?? (layout === "stack" ? hinge : undefined);
      // Keep the token in the strip of text the sheet leaves visible.
      surface.revealOffset(span.end, top && surface.scroller.getBoundingClientRect().bottom - top + 14);
      const again = () => void place();
      // Not the window's resize event: unfolding, Safari sends the last one before the page has its final width.
      const ro = new ResizeObserver(again);
      ro.observe(document.querySelector("[data-panes]")!);
      return () => ro.disconnect();
    }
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
  }, [surface, span.start, span.end, span.topK.length, pinned, mode, layout, hinge]);

  const chosenAt = span.topK.findIndex((c) => (c.tokenId !== undefined && span.tokenId !== undefined ? c.tokenId === span.tokenId : c.token === span.text));
  useEffect(() => {
    setPick(chosenAt === 0 && span.topK.length > 1 ? 1 : 0);
  }, [span.start, chosenAt, span.topK.length]);
  useEffect(() => {
    if (pinned) box.current?.focus({ preventScroll: true });
  }, [pinned, span.start]);

  const close = () => {
    store.closeInspector();
    if (!isTouch()) surface.focus();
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
  /** The ones Fork top 3 would follow */
  const forkable = span.topK.flatMap((c, i) => (c.token && !c.token.includes("\uFFFD") ? [i] : [])).slice(0, 3);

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
      className={`fixed z-30 flex flex-col outline-none ${layout === "dock" ? "bg-ground py-1 pr-4 pl-3" : layout === "stack" ? "bg-ground px-4 pt-2 pb-(--foot)" : ""}`}
      style={{ width: pos?.width ?? WIDTH, height: pos?.height, left: pos?.left ?? 0, top: pos?.top ?? 0, maxHeight: pos?.maxHeight, opacity: pos ? 1 : 0 }}
    >
      <div className={`pop flex min-h-0 flex-col ${layout === "float" ? "" : "flex-1"} ${layout === "sheet" ? "rounded-t-3xl rounded-b-none pb-(--foot)" : ""}`}>
        {mode === "paused" && (
          <div className="flex shrink-0 items-center gap-2 px-5 pt-3 text-(--clay)">
            <Icon name="pause" size={15} />
            <span className="font-semibold">Paused at a fork</span>
          </div>
        )}
        <div className="shrink-0 px-5 pt-3.5 pb-2.5">
          <div className="flex items-baseline gap-3 text-[20px] leading-7 font-semibold">
            <span className="min-w-0 truncate" title={JSON.stringify(span.text)}>
              {visibleToken(span.text)}
            </span>
            <span className="ml-auto tabular-nums" data-testid="chosen-prob">
              {span.chosenIsBound && "\u2264\u2009"}
              {percent(span.chosenProb)}
            </span>
          </div>
          <dl className="mt-1.5 grid grid-cols-3 gap-x-3 gap-y-1.5 tabular-nums">
            <Stat label="Logprob" value={`${span.chosenIsBound ? "\u2264 " : ""}${span.chosenLogprob.toFixed(3)}`} />
            <Stat
              label="Entropy"
              value={`${exact ? "" : "\u2265 "}${span.entropy.toFixed(2)} nats`}
              sub={`${exact ? "" : "\u2265 "}${(span.entropy * NATS_TO_BITS).toFixed(2)} bits`}
              title={exact ? "Exact: the listed candidates cover the whole distribution" : `Lower bound: ${percent(span.residual)} of the probability is outside the top ${span.topK.length}`}
            />
            <Stat label="Top-2 margin" value={percent(span.top1Top2Margin)} sub={exact ? "tail ~0%" : `tail ${percent(span.residual)}`} />
          </dl>
          <p className="mt-1.5 text-[12.5px] text-ink-3 tabular-nums touch:hidden">
            {SOURCE[span.source]} token, chars {span.start}
            {"\u2013"}
            {span.end}, {new TextEncoder().encode(span.text).length} bytes{span.tokenId !== undefined && `, id ${span.tokenId}`}
          </p>
        </div>

        {span.topK.length > 0 ? (
          <ol ref={list} className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-1" aria-label="Alternatives">
            {span.topK.map((c, i) => (
              <li key={`${c.tokenId ?? ""}:${c.token}:${i}`}>
                <button
                  onClick={() => choose(i)}
                  onMouseMove={() => pick !== i && setPick(i)}
                  disabled={!c.token}
                  tabIndex={-1}
                  aria-current={i === chosenAt || undefined}
                  data-alt={i === chosenAt ? "chosen" : "other"}
                  className={`flex h-8 w-full items-center gap-2.5 rounded-lg px-3 text-left text-[15px] tabular-nums touch:h-10 touch:text-[16px] ${i === pick && pinned ? "bg-hover" : "hover:bg-hover"}`}
                >
                  <span className="w-3 shrink-0 text-right text-[12px] text-ink-3 touch:hidden">{i < 9 ? i + 1 : ""}</span>
                  <span className={`min-w-0 flex-1 truncate ${i === chosenAt ? "font-semibold" : ""}`}>{c.token ? visibleToken(c.token) : <span className="text-ink-3">end of text</span>}</span>
                  <span className="w-[112px] shrink-0 max-[420px]:w-[96px] dock:w-[138px] stack:w-[280px]" aria-hidden="true">
                    <span className="bar" data-fork={forkable.includes(i) || undefined} style={{ width: `${(c.prob / maxP) * 100}%` }} />
                  </span>
                  <span className="w-[52px] shrink-0 text-right text-[14px]">{percent(c.prob)}</span>
                  <span className="flex w-[38px] shrink-0 justify-end text-[13px] text-ink-3" title="Logprob difference from the chosen token">
                    {i === chosenAt ? <Icon name="check" size={15} /> : signed(c.logprob - span.chosenLogprob)}
                  </span>
                </button>
              </li>
            ))}
            {chosenAt < 0 && <li className="px-3 py-1.5 text-[13px] text-ink-3">The chosen token is outside the top {span.topK.length}.</li>}
          </ol>
        ) : (
          <p className="px-5 py-2 text-ink-3">The server returned no alternatives for this token.</p>
        )}

        <div className="flex shrink-0 items-center gap-2 px-4 pt-2 pb-4">
          {(mode === "paused" || atEnd) && (
            <button className="key clay h-10 px-4 text-[15px] touch:h-11" onClick={() => store.generate()} title={keyLabel(commandKeys("generate"))}>
              {mode === "paused" ? "Accept and continue" : "Continue"}
            </button>
          )}
          <button className="key px-4 font-semibold" onClick={() => void store.forkStorm({ nodeId, spanIndex: span.index })} title="F">
            Fork top 3
          </button>
          <span className="ml-auto flex">
            {layout !== "float" &&
              ([[-1, "left", "Previous token"], [1, "right", "Next token"]] as const).map(([d, icon, label]) => (
                <button key={d} className="btn px-1.5" disabled={!store.active.spans[span.index + d]} onClick={() => store.inspect(span.index + d, "pinned")} aria-label={label}><Icon name={icon} size={18} /></button>
              ))}
            <button className="btn px-2 touch:px-1.5" onClick={close} aria-label="Close inspector" title="Esc">
              <Icon name="close" size={17} />
            </button>
          </span>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, sub, title }: { label: string; value: string; sub?: string; title?: string }) {
  return (
    <div title={title}>
      <dt className="text-[12.5px] text-ink-3">{label}</dt>
      <dd>{value}</dd>
      {sub && <dd className="text-[12.5px] text-ink-3">{sub}</dd>}
    </div>
  );
}
