import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { EngineName } from "../engine/types";
import { activeNode, meanEntropy } from "../loom/dag";
import { isFork, type Lens } from "../loom/lenses";
import { findSpanIndex } from "../loom/spans";
import { BROWSER_MODELS } from "../providers/browser/models";
import { browserEngine, webGpuProblem } from "../providers/browser/provider";
import { store } from "../state/store";
import { useStore } from "../state/useStore";
import { commandKeys, commands, compareSiblings } from "./commands";
import { keyLabel, percent, visibleToken } from "./format";
import { Icon } from "./Icon";
import { isTouch, type Layout, useLayout } from "./layout";

const LENS_LABEL: Record<Lens, string> = { surprise: "Surprise", fork: "Fork-Finder", provenance: "Provenance", clean: "Clean" };
const LENS_KEY: Record<Lens, string> = { surprise: "alt+1", fork: "alt+2", provenance: "alt+3", clean: "mod+." };
const run = (id: string) => () => commands.find((c) => c.id === id)!.run();

/** The name of the loom, written into the plaster until it is edited */
function Title() {
  const title = useStore((s) => s.loom.title);
  const loomId = useStore((s) => s.loom.id);
  return (
    <input
      key={loomId}
      className="h-9 w-full min-w-0 max-w-[300px] flex-1 truncate rounded-lg bg-transparent px-2 text-[17px] font-semibold hover:bg-hover touch:h-10"
      defaultValue={title}
      aria-label="Loom title"
      onBlur={(e) => e.target.value.trim() && e.target.value !== title && store.setTitle(e.target.value.trim())}
      onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
    />
  );
}

const END = "inset(-4px round 99px)";
/** Lets the raised key slide along the groove to where it was asked to go. The labels stay where they are. */
function useSlide(value: string, slides: boolean) {
  const trough = useRef<HTMLSpanElement>(null);
  const was = useRef<HTMLElement | null>(null);
  const last = useRef<Animation | null>(null);
  useLayoutEffect(() => {
    if (!slides) return;
    const key = trough.current!.querySelector<HTMLElement>('[aria-pressed="true"]');
    const from = was.current;
    was.current = key;
    if (!key || !from || from === key || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const left = from.offsetLeft - key.offsetLeft;
    const right = key.offsetWidth - from.offsetWidth - left;
    const slide = key.animate(
      // In the round end its shadow is cut to the shape of the groove.
      [{ left: `${left}px`, right: `${right}px`, ...(from.nextElementSibling ? {} : { clipPath: END }) }, { left: "0px", right: "0px" }],
      { duration: 170, easing: "cubic-bezier(0.33, 1, 0.68, 1)", pseudoElement: "::before" },
    );
    const groove = trough.current!;
    const done = () => void (last.current === slide && groove.removeAttribute("data-sliding"));
    last.current = slide;
    groove.setAttribute("data-sliding", "");
    slide.finished.then(done, done);
  }, [value, slides]);
  return trough;
}

/** Two or more keys in one trough. The one that is set stands up. */
export function Keys<T extends string>({ label, value, options, onPick, slides = false, className = "" }: { label: string; value: T; options: { id: T; text: string; title?: string; disabled?: boolean; lens?: boolean }[]; onPick: (id: T) => void; slides?: boolean; className?: string }) {
  const trough = useSlide(value, slides);
  return (
    <span ref={trough} className={`trough flex ${className}`} role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.id} aria-pressed={value === o.id} title={o.title} disabled={o.disabled} data-lens-button={o.lens ? o.id : undefined} onClick={() => onPick(o.id)} className="trough-key">
          {o.text}
        </button>
      ))}
    </span>
  );
}

function Lenses({ className = "" }: { className?: string }) {
  const lens = useStore((s) => s.settings.lens);
  return (
    <Keys
      label="Lens"
      value={lens}
      options={(Object.keys(LENS_LABEL) as Lens[]).map((id) => ({ id, text: LENS_LABEL[id], title: keyLabel(LENS_KEY[id]), lens: true }))}
      onPick={(l) => (l === "clean" ? store.toggleClean() : store.setLens(l))}
      slides
      className={className}
    />
  );
}

/** Branches still being written elsewhere */
function Running() {
  const others = useStore((s) => s.streaming.size - (s.streaming.has(s.loom.activeId) ? 1 : 0));
  if (!others) return null;
  return (
    <button className="btn shrink-0" onClick={() => store.stopAll()} title="Stop all generation" aria-label={`${others} more running. Stop all`}>
      <span className="streaming-dot size-2 rounded-full bg-(--clay)" />
      {others}
      <span className="whitespace-nowrap max-[1120px]:hidden touch:hidden">more running</span>
    </button>
  );
}

function AutoPause({ compact = false }: { compact?: boolean }) {
  const pause = useStore((s) => s.settings.autoPause);
  return (
    <button className={`btn ${compact ? "btn-sunk" : "gap-2.5 bg-transparent! text-ink!"}`} aria-pressed={pause.on} onClick={run("pause")} title={`Stop and inspect when entropy passes ${pause.entropy.toFixed(2)} nats  ${keyLabel(commandKeys("pause"))}`}>
      {compact ? <Icon name="pause" size={17} /> : <span className="toggle" aria-hidden="true" />}
      <span className={compact ? "sr-only" : ""}>Auto-pause</span>
    </button>
  );
}

function Continue({ className = "" }: { className?: string }) {
  const streaming = useStore((s) => s.streaming.has(s.loom.activeId));
  return (
    <button className={`key clay ${className}`} onClick={run("generate")} title={keyLabel(commandKeys("generate"))} data-testid="generate">
      {streaming && <Icon name="stop" size={13} />}
      {streaming ? "Stop" : "Continue"}
    </button>
  );
}

function Tools() {
  const rail = useStore((s) => s.settings.railOpen);
  const size = isTouch() ? 19 : 17;
  return (
    <span className="flex">
      <button className="btn px-1.5" onClick={run("palette")} aria-label="Command palette" title={`Commands  ${keyLabel(commandKeys("palette"))}`}>
        <Icon name="search" size={size} />
      </button>
      <button className="btn px-1.5" onClick={run("settings")} aria-label="Settings" title={`Settings  ${keyLabel(commandKeys("settings"))}`}>
        <Icon name="gear" size={size} />
      </button>
      <button className="btn btn-sunk px-1.5" aria-pressed={rail} onClick={run("rail")} aria-label="Loom Rail" title={`Loom Rail  ${keyLabel(commandKeys("rail"))}`}>
        <Icon name="rail" size={size} />
      </button>
    </span>
  );
}

function Tilt({ compact = false }: { compact?: boolean }) {
  const tilted = useStore((s) => s.tilted);
  const lens = useStore((s) => s.settings.lens);
  const raised = useStore((s) => s.raised);
  // Nothing stands up in the Clean lens, and without WebGL there is nothing to look at from the side.
  if (!raised || (lens === "clean" && !tilted)) return null;
  return (
    <button className={compact ? "btn btn-sunk px-1.5" : "key"} aria-pressed={tilted} onClick={run("tilt")} title={keyLabel(commandKeys("tilt"))} aria-label={compact ? "Tilt page" : undefined} data-testid="tilt">
      {compact ? <Icon name="tilt" size={19} /> : tilted ? "Lay flat" : "Tilt page"}
    </button>
  );
}

export function Header() {
  const layout = useLayout();
  if (layout === "float")
    return (
      <header className="grid h-(--head) shrink-0 grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-4 pr-4 pl-5.5 max-[1120px]:grid-cols-[minmax(0,1fr)_auto_auto] max-[900px]:gap-2 max-[900px]:px-3">
        <div className="flex min-w-0 items-center gap-3">
          <Title />
          <Running />
        </div>
        <Lenses className="max-[900px]:[&_button]:px-2.5" />
        <div className="flex items-center justify-end gap-3 max-[900px]:gap-1.5">
          <span className="max-[1040px]:hidden"><AutoPause /></span>
          <span className="min-[1041px]:hidden"><AutoPause compact /></span>
          <Continue className="min-w-[132px] max-[900px]:min-w-0" />
          <Tools />
        </div>
      </header>
    );
  if (layout === "dock")
    // Nothing lies across the hinge.
    return (
      <header className="grid h-(--head) shrink-0 grid-cols-2 items-center typing:has-[:focus]:grid typing:hidden">
        <div className="flex min-w-0 items-center gap-1 pr-4 pl-3.5">
          <Title />
          <span className="ml-auto flex items-center"><Running /><AutoPause /></span>
        </div>
        <div className="flex min-w-0 items-center gap-2 pr-2.5 pl-4">
          <Lenses className="min-w-0 flex-1 [&_button]:flex-1 [&_button]:px-1 max-[950px]:[&_button]:px-0 max-[950px]:[&_button]:text-[14px]" />
          <Tools />
        </div>
      </header>
    );
  return (
    <header className="flex h-(--head) shrink-0 items-center pr-1.5 pl-2.5 typing:has-[:focus]:flex typing:hidden">
      <Title />
      <span className="ml-auto flex shrink-0 items-center">
        <Running />
        <AutoPause compact />
        <Tilt compact />
        <Tools />
      </span>
    </header>
  );
}

/** Under the text, for mouse and keyboard */
export function Shelf() {
  const inspect = useStore((s) => s.settings.inspectMode);
  return (
    <div className="flex min-h-15 shrink-0 items-center gap-4 pr-6 pl-7">
      <LensBar />
      <span className="ml-auto flex shrink-0 items-center gap-4">
        <button className="btn btn-sunk px-2.5" aria-pressed={inspect} onClick={run("inspectmode")} aria-label="Inspect on click" title={`Click any word to inspect it  ${keyLabel(commandKeys("inspectmode"))}. Or hold ${keyLabel("alt")} and hover.`}>
          <Icon name="inspect" size={17} />
        </button>
        <Tilt />
        <Pager />
      </span>
    </div>
  );
}

/** Everything a thumb needs, along the bottom */
export function Controls({ layout }: { layout: Layout }) {
  if (layout === "dock")
    return (
      <footer className="grid shrink-0 grid-cols-2 pb-(--foot) typing:grid-cols-1">
        <div className="flex min-w-0 items-center gap-3 pr-4 pl-4">
          <TapMode />
          <Pager />
          <Continue className="ml-auto hidden typing:flex" />
        </div>
        <div className="flex min-w-0 items-center gap-3 pr-4 pl-4 typing:hidden">
          <Note />
          <span className="ml-auto" />
          <Tilt />
          <Continue className="min-w-[128px]" />
        </div>
        <div className="order-first col-span-2 short:hidden typing:hidden">
          <LensBar />
        </div>
      </footer>
    );
  return (
    <footer className="flex shrink-0 flex-col pb-(--foot) typing:pb-2 short:flex-row short:items-center">
      <LensBar note />
      <div className="px-3 pb-2.5 typing:hidden short:flex-1 short:pb-0">
        <Lenses className="[&_button]:flex-1 [&_button]:px-1 max-[350px]:[&_button]:px-0 max-[350px]:[&_button]:text-[13.5px]" />
      </div>
      <div className="flex items-center gap-2.5 px-3 pt-0.5 max-[420px]:gap-2 short:pl-0">
        <TapMode />
        <Pager />
        <Continue className="ml-auto shrink-0 max-[420px]:px-4" />
      </div>
    </footer>
  );
}

export function Slider({ label, value, min, max, step, format, onChange, width = 92 }: { label: string; value: number; min: number; max: number; step: number; format: (v: number) => string; onChange: (v: number) => void; width?: number | string }) {
  return (
    <label className="flex items-center gap-2 whitespace-nowrap text-ink-2">
      {label}
      <input type="range" aria-label={label} min={min} max={max} step={step} value={value} style={{ width, "--fill": `${((value - min) / (max - min)) * 100}%` } as React.CSSProperties} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="w-[4.9em] tabular-nums text-ink">{format(value)}</span>
    </label>
  );
}

const nats = (v: number) => `${v.toFixed(2)} nats`;

/** Legend for the current lens, with the thresholds that shape it. */
function LensBar({ note = false }: { note?: boolean }) {
  const lens = useStore((s) => s.settings.lens);
  const t = useStore((s) => s.settings.thresholds);
  const pause = useStore((s) => s.settings.autoPause);
  const node = useStore((s) => activeNode(s.loom));
  const forks = useMemo(() => (lens === "fork" ? node.spans.reduce((n, s) => n + (isFork(s, t) ? 1 : 0), 0) : 0), [lens, node, t]);
  const set = (patch: Partial<typeof t>) => store.settings({ thresholds: { ...t, ...patch } });
  return (
    <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-5 gap-y-1 text-[13.5px] text-ink-2 touch:gap-x-4 touch:gap-y-0 touch:px-4 typing:hidden short:hidden" data-testid="lens-bar">
      {lens === "surprise" && (
        <span className="flex items-center gap-3 max-[420px]:gap-2">
          Expected
          <span className="flex gap-1 max-[420px]:gap-0.5" aria-hidden="true">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <span key={i} className="cube" style={{ "--h": i } as React.CSSProperties} />)}
          </span>
          Surprising
        </span>
      )}
      {lens === "fork" && (
        <>
          <Slider label="Entropy above" value={t.forkEntropy} min={0.2} max={2.3} step={0.05} format={nats} onChange={(v) => set({ forkEntropy: v })} />
          <Slider label="or margin below" value={t.forkMargin} min={0} max={0.5} step={0.01} format={percent} onChange={(v) => set({ forkMargin: v })} />
          <span className="tabular-nums" data-testid="fork-count">
            {forks} of {node.spans.length} tokens
          </span>
        </>
      )}
      {lens === "provenance" && (
        <>
          <span className="flex items-center gap-2 touch:h-10">
            <Key css="underline 2px var(--human)">Yours</Key>
            <Key css="underline dotted 2px var(--human)">Unscored</Key>
            <Key css="underline wavy 1.5px var(--override)">Surprising</Key>
            <Key css="underline double 1.5px var(--splice)">Spliced</Key>
          </span>
          <Slider label="Surprising above" value={t.overrideSurprise} min={0.5} max={10} step={0.25} format={nats} onChange={(v) => set({ overrideSurprise: v })} />
        </>
      )}
      {lens === "clean" && !note && <span>Only the words. Nothing is marked.</span>}
      {pause.on && <Slider label="Pause above" value={pause.entropy} min={0.5} max={2.3} step={0.05} format={nats} onChange={(v) => store.settings({ autoPause: { ...pause, entropy: v } })} />}
      {note && <span className="ml-auto"><Note /></span>}
    </div>
  );
}

/** What a tap on the text does. Writing raises the keyboard, inside the tap as iOS requires. */
function TapMode() {
  const inspect = useStore((s) => s.settings.inspectMode);
  return (
    <Keys
      label="Tapping the text"
      value={inspect ? "inspect" : "write"}
      options={[{ id: "inspect", text: "Inspect" }, { id: "write", text: "Write" }]}
      className="shrink-0 [&_button]:px-3 max-[420px]:[&_button]:px-2.5"
      onPick={(id) => {
        store.settings({ inspectMode: id === "inspect" });
        if (id === "inspect") (document.activeElement as HTMLElement | null)?.blur();
        else {
          store.closeInspector();
          store.surface?.setKeyboard(true);
          store.surface?.focus();
        }
      }}
    />
  );
}

/** Steps through the branches that leave the same place */
function Pager() {
  const loom = useStore((s) => s.loom);
  const caret = useStore((s) => s.caret);
  const paused = useStore((s) => s.inspector?.mode === "paused");
  void loom;
  void caret;
  const g = store.siblings();
  if (!g || (paused && !isTouch())) return null;
  const step = (d: 1 | -1) => () => {
    store.cycleSibling(d);
    if (!isTouch()) store.surface?.focus();
  };
  return (
    <div className="trough flex shrink-0 items-center max-[350px]:hidden typing:hidden" data-testid="sibling-pill">
      <button className="btn rounded-full px-2 touch:min-w-9 touch:px-0" onClick={step(-1)} aria-label="Previous sibling branch" title={keyLabel(commandKeys("prev"))}>
        <Icon name="left" />
      </button>
      <span className="px-1 whitespace-nowrap tabular-nums touch:px-0" aria-live="polite">
        <span className="max-[420px]:sr-only">Branch </span>{g.index + 1} / {g.memberIds.length}
      </span>
      <button className="btn rounded-full px-2 touch:min-w-9 touch:px-0" onClick={step(1)} aria-label="Next sibling branch" title={keyLabel(commandKeys("next"))}>
        <Icon name="right" />
      </button>
      <button className="btn rounded-full px-2 max-[420px]:hidden" onClick={compareSiblings} aria-label="Compare with next sibling" title={`Compare ${keyLabel(commandKeys("compare"))}`}>
        <Icon name="compare" />
      </button>
    </div>
  );
}

function Key({ css, children }: { css: string; children: string }) {
  return <span className="chip" style={{ textDecoration: css, textUnderlineOffset: 3 }}>{children}</span>;
}

/** Offers the real model while the demo is running, and shows its download once started. */
function BrowserModelHint({ provider }: { provider: "demo" | "browser" | "server" }) {
  const engine = useSyncExternalStore(browserEngine.subscribe, browserEngine.get);
  const [able, setAble] = useState(false);
  useEffect(() => void webGpuProblem().then((p) => setAble(p === null)), []);
  const open = () => {
    store.settings({ provider: "browser" });
    store.openPanel("settings");
  };
  if (provider === "demo") return able ? <button className="link max-[420px]:hidden" onClick={open} data-testid="run-in-tab">Run a real model in this tab</button> : null;
  if (provider !== "browser" || engine.status !== "loading" || !engine.model) return null;
  const share = engine.loaded / BROWSER_MODELS[engine.model].bytes;
  return <span className="text-accent" role="status">{share < 1 && engine.loaded ? `Loading ${Math.round(share * 100)}%` : "Starting the model\u2026"}</span>;
}

/** What the page wants you to know, or could do for you */
function Note() {
  const node = useStore((s) => activeNode(s.loom));
  const scoring = useStore((s) => s.scoring);
  const saved = useStore((s) => s.saved);
  const provider = useStore((s) => s.settings.provider);
  const touch = useLayout() !== "float";
  const covered = node.spans.reduce((n, s) => n + s.text.length, 0);
  // The first token of a document has no context, so it can never be scored. Do not nag about it.
  const unscored = node.text.length - covered - (node.spans[0]?.start ?? 0 ? Math.min(node.spans[0].start, 24) : 0);
  if (saved === "off" && touch) return <span className="text-danger">Not saved</span>;
  if (scoring) return <span className="text-accent" role="status">Rescoring{scoring.total ? ` ${scoring.done} / ${scoring.total}` : "\u2026"}</span>;
  if (unscored > 0)
    return (
      <button className="link" onClick={() => void store.rescore()} title={keyLabel(commandKeys("rescore"))} data-testid="rescore">
        {touch ? `Rescore ${unscored}` : `${unscored} characters unscored. Rescore`}
      </button>
    );
  return <BrowserModelHint provider={provider} />;
}

export function StatusBar({ engine }: { engine: EngineName | null }) {
  const node = useStore((s) => activeNode(s.loom));
  const caret = useStore((s) => s.caret);
  const saved = useStore((s) => s.saved);
  const settings = useStore((s) => s.settings);
  const at = caret > 0 ? caret - 1 : 0;
  const i = findSpanIndex(node.spans, caret) >= 0 ? findSpanIndex(node.spans, caret) : findSpanIndex(node.spans, at);
  const span = node.spans[i];
  const mean = meanEntropy(node);
  return (
    <footer className="flex min-h-8 shrink-0 items-center gap-5 overflow-hidden px-7 pb-1.5 text-[12.5px] whitespace-nowrap text-ink-3 tabular-nums">
      <button className="hover:text-ink" onClick={() => store.openPanel("settings")} title="Connection settings">
        {settings.provider === "demo" ? "Demo model" : settings.provider === "browser" ? BROWSER_MODELS[settings.browserModel].label : settings.server.model || "Local server"}
      </button>
      <Note />
      <span>{node.spans.length} tokens</span>
      {mean !== null && <span>mean entropy {mean.toFixed(2)} nats</span>}
      <span className="ml-auto truncate">
        {span && (
          <>
            <span className="font-mono">{visibleToken(span.text)}</span> {percent(span.chosenProb)}, {span.entropy.toFixed(2)} nats
          </>
        )}
      </span>
      <span title={engine === "opaque-range" ? "Native textarea painted with CSS highlights" : "Fallback editor"}>{engine === "opaque-range" ? "OpaqueRange" : engine === "codemirror" ? "CodeMirror" : ""}</span>
      <span className={saved === "off" ? "text-danger" : ""}>{saved === "off" ? "Not saved" : saved === "saving" ? "Saving\u2026" : "Saved"}</span>
    </footer>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-24 z-50 flex flex-col items-center gap-3 px-4 touch:bottom-[calc(var(--foot)+148px)] halves:bottom-[calc(var(--foot)+64px)] dock:left-1/2 short:bottom-[calc(var(--foot)+64px)] typing:bottom-[calc(var(--foot)+64px)]" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="pop pointer-events-auto flex max-w-[min(560px,100%)] items-start gap-3 py-2 pr-2 pl-3.5" data-tone={t.tone} data-testid="toast">
          {t.tone === "error" && <span className="mt-0.5 font-semibold text-danger">Error</span>}
          <span className="mt-0.5">{t.text}</span>
          {t.action && (
            <button className="shrink-0 rounded px-1.5 py-0.5 font-medium text-accent hover:bg-hover" onClick={() => { store.dismissToast(t.id); t.action!.run(); }}>
              {t.action.label}
            </button>
          )}
          <button className="btn h-6 px-1" onClick={() => store.dismissToast(t.id)} aria-label="Dismiss">
            <Icon name="close" size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
