import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { EngineName } from "../engine/types";
import { activeNode, meanEntropy } from "../loom/dag";
import { isFork, type Lens } from "../loom/lenses";
import { findSpanIndex } from "../loom/spans";
import { BROWSER_MODELS } from "../providers/browser/models";
import { browserEngine, webGpuProblem } from "../providers/browser/provider";
import { store } from "../state/store";
import { useStore } from "../state/useStore";
import { commandKeys, commands } from "./commands";
import { keyLabel, percent, visibleToken } from "./format";
import { Icon } from "./Icon";
import { useLayout } from "./layout";

const LENS_LABEL: Record<Lens, string> = { surprise: "Surprise", fork: "Fork-Finder", provenance: "Provenance", clean: "Clean" };
const LENS_KEY: Record<Lens, string> = { surprise: "alt+1", fork: "alt+2", provenance: "alt+3", clean: "mod+." };
const run = (id: string) => () => commands.find((c) => c.id === id)!.run();

export function Header() {
  const title = useStore((s) => s.loom.title);
  const loomId = useStore((s) => s.loom.id);
  const lens = useStore((s) => s.settings.lens);
  const streaming = useStore((s) => s.streaming.has(s.loom.activeId));
  const others = useStore((s) => s.streaming.size - (s.streaming.has(s.loom.activeId) ? 1 : 0));
  const pause = useStore((s) => s.settings.autoPause);
  const rail = useStore((s) => s.settings.railOpen);
  return (
    <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-line px-3 py-1.5 touch:gap-x-1.5 touch:px-2 touch:max-md:border-b-0 touch:max-md:pb-0">
      <input
        key={loomId}
        className="w-[220px] min-w-0 truncate rounded-md bg-transparent px-1.5 py-1 text-[14px] font-semibold hover:bg-hover max-lg:w-[150px] touch:max-md:w-0 touch:max-md:flex-1"
        defaultValue={title}
        aria-label="Loom title"
        onBlur={(e) => e.target.value.trim() && e.target.value !== title && store.setTitle(e.target.value.trim())}
        onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
      />
      <div className="flex rounded-lg bg-chrome p-0.5 lg:mx-auto touch:max-md:order-last touch:max-md:w-full typing:max-md:hidden" role="group" aria-label="Lens">
        {(Object.keys(LENS_LABEL) as Lens[]).map((l) => (
          <button
            key={l}
            data-lens-button={l}
            aria-pressed={lens === l}
            title={keyLabel(LENS_KEY[l])}
            onClick={() => (l === "clean" ? store.toggleClean() : store.setLens(l))}
            className={`h-7 rounded-md px-2.5 touch:h-9 touch:text-[14px] touch:max-md:flex-1 touch:max-md:px-1 ${lens === l ? "bg-raised font-medium text-ink shadow-[0_1px_2px_rgb(0_0_0/.12)]" : "text-ink-2 hover:text-ink"}`}
          >
            {LENS_LABEL[l]}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-1 max-lg:ml-auto">
        {others > 0 && (
          <button className="btn" onClick={() => store.stopAll()} title="Stop all generation">
            <span className="streaming-dot size-1.5 rounded-full bg-accent" />
            {others} more running
          </button>
        )}
        <button className="btn" aria-pressed={pause.on} onClick={run("pause")} title={`Stop and inspect when entropy passes ${pause.entropy.toFixed(2)} nats  ${keyLabel(commandKeys("pause"))}`}>
          <Icon name="pause" size={13} />
          <span className="touch:max-md:sr-only">Auto-pause</span>
        </button>
        <button className="btn bg-accent! px-3! font-medium text-accent-ink! hover:opacity-90" onClick={run("generate")} title={keyLabel(commandKeys("generate"))} data-testid="generate">
          <Icon name={streaming ? "stop" : "play"} size={12} />
          {streaming ? "Stop" : "Continue"}
        </button>
        <button className="btn px-1.5" onClick={run("palette")} aria-label="Command palette" title={`Commands  ${keyLabel(commandKeys("palette"))}`}>
          <Icon name="search" />
        </button>
        <button className="btn px-1.5" onClick={run("settings")} aria-label="Settings" title={`Settings  ${keyLabel(commandKeys("settings"))}`}>
          <Icon name="gear" />
        </button>
        <button className="btn px-1.5" aria-pressed={rail} onClick={run("rail")} aria-label="Loom Rail" title={`Loom Rail  ${keyLabel(commandKeys("rail"))}`}>
          <Icon name="rail" />
        </button>
      </div>
    </header>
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
export function LensBar() {
  const lens = useStore((s) => s.settings.lens);
  const t = useStore((s) => s.settings.thresholds);
  const pause = useStore((s) => s.settings.autoPause);
  const node = useStore((s) => activeNode(s.loom));
  const inspectMode = useStore((s) => s.settings.inspectMode);
  const forks = useMemo(() => (lens === "fork" ? node.spans.reduce((n, s) => n + (isFork(s, t) ? 1 : 0), 0) : 0), [lens, node, t]);
  const set = (patch: Partial<typeof t>) => store.settings({ thresholds: { ...t, ...patch } });
  const touch = useLayout() !== "float";
  if (lens === "clean" && !touch) return null;
  return (
    <div className="flex min-h-9 shrink-0 flex-wrap items-center gap-x-5 gap-y-0.5 px-4.5 py-1 text-[12.5px] text-ink-2 touch:gap-x-2 touch:px-3 typing:max-md:hidden" data-testid="lens-bar">
      {lens === "surprise" && (
        <span className="flex items-center gap-2">
          Expected
          <span className="flex" aria-hidden="true">
            {[0, 1, 2, 3, 4, 5, 6, 7].map((i) => <span key={i} className="h-3 w-4.5 touch:max-md:w-2 first:rounded-l-sm first:border first:border-r-0 first:border-line last:rounded-r-sm" style={{ background: i ? `var(--lp-${i})` : undefined }} />)}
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
          <Key css="underline 2px var(--human)" wash="var(--human-wash)">Yours</Key>
          <Key css="underline dotted 2px var(--human)" wash="var(--human-wash)">Yours, unscored</Key>
          <Key css="underline wavy 1.5px var(--override)" wash="var(--override-wash)">Yours, and surprising</Key>
          <Key css="underline double 1.5px var(--splice)" wash="var(--splice-wash)">Spliced</Key>
          <Slider label="Surprising above" value={t.overrideSurprise} min={0.5} max={10} step={0.25} format={nats} onChange={(v) => set({ overrideSurprise: v })} />
        </>
      )}
      <span className="ml-auto flex items-center gap-4">
        {pause.on && <Slider label="Pause above" value={pause.entropy} min={0.5} max={2.3} step={0.05} format={nats} onChange={(v) => store.settings({ autoPause: { ...pause, entropy: v } })} />}
        {touch ? (
          <TapMode inspect={inspectMode} />
        ) : (
          <button className="btn -my-1 text-[12.5px]" aria-pressed={inspectMode} onClick={run("inspectmode")} title={`Click any token to inspect it  ${keyLabel(commandKeys("inspectmode"))}. Or hold ${keyLabel("alt")} and hover.`}>
            Inspect on click
          </button>
        )}
      </span>
    </div>
  );
}

/** What a tap on the text does. Writing raises the keyboard, inside the tap as iOS requires. */
function TapMode({ inspect }: { inspect: boolean }) {
  const pick = (on: boolean) => () => {
    store.settings({ inspectMode: on });
    if (on) (document.activeElement as HTMLElement | null)?.blur();
    else {
      store.closeInspector();
      store.surface?.setKeyboard(true);
      store.surface?.focus();
    }
  };
  return (
    <span className="flex rounded-lg bg-chrome p-0.5" role="group" aria-label="Tapping the text">
      {([["Inspect", true], ["Write", false]] as const).map(([label, on]) => (
        <button key={label} aria-pressed={inspect === on} onClick={pick(on)} className={`h-8 rounded-md px-3 text-[14px] ${inspect === on ? "bg-raised font-medium text-ink shadow-[0_1px_2px_rgb(0_0_0/.12)]" : "text-ink-2"}`}>
          {label}
        </button>
      ))}
    </span>
  );
}

function Key({ css, wash, children }: { css: string; wash: string; children: string }) {
  return <span style={{ textDecoration: css, background: wash, textUnderlineOffset: 3 }}>{children}</span>;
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
  if (provider === "demo") return able ? <button className="text-accent hover:underline" onClick={open} data-testid="run-in-tab">Run a real model in this tab</button> : null;
  if (provider !== "browser" || engine.status !== "loading" || !engine.model) return null;
  const share = engine.loaded / BROWSER_MODELS[engine.model].bytes;
  return <span className="text-accent" role="status">{share < 1 && engine.loaded ? `Loading ${Math.round(share * 100)}%` : "Starting the model\u2026"}</span>;
}

export function StatusBar({ engine }: { engine: EngineName | null }) {
  const node = useStore((s) => activeNode(s.loom));
  const caret = useStore((s) => s.caret);
  const saved = useStore((s) => s.saved);
  const scoring = useStore((s) => s.scoring);
  const settings = useStore((s) => s.settings);
  const at = caret > 0 ? caret - 1 : 0;
  const i = findSpanIndex(node.spans, caret) >= 0 ? findSpanIndex(node.spans, caret) : findSpanIndex(node.spans, at);
  const span = node.spans[i];
  const mean = meanEntropy(node);
  const covered = node.spans.reduce((n, s) => n + s.text.length, 0);
  // The first token of a document has no context, so it can never be scored. Do not nag about it.
  const unscored = node.text.length - covered - (node.spans[0]?.start ?? 0 ? Math.min(node.spans[0].start, 24) : 0);
  return (
    <footer className="flex min-h-7 shrink-0 items-center gap-4 overflow-hidden border-t border-line px-4.5 text-[11.5px] whitespace-nowrap text-ink-3 tabular-nums touch:px-3 touch:text-[13px] touch:pb-[max(0px,calc(env(safe-area-inset-bottom)-10px))] touch:[&_button]:h-9 typing:hidden">
      <button className="hover:text-ink" onClick={() => store.openPanel("settings")} title="Connection settings">
        {settings.provider === "demo" ? "Demo model" : settings.provider === "browser" ? BROWSER_MODELS[settings.browserModel].label : settings.server.model || "Local server"}
      </button>
      <BrowserModelHint provider={settings.provider} />
      <span className="touch:max-md:hidden">{node.spans.length} tokens</span>
      {mean !== null && <span className="touch:hidden">mean entropy {mean.toFixed(2)} nats</span>}
      {scoring ? (
        <span className="text-accent" role="status">Rescoring{scoring.total ? ` ${scoring.done} / ${scoring.total}` : "\u2026"}</span>
      ) : (
        unscored > 0 && (
          <button className="text-accent hover:underline" onClick={() => void store.rescore()} title={keyLabel(commandKeys("rescore"))} data-testid="rescore">
            {unscored} <span className="touch:max-md:hidden">characters </span>unscored. Rescore
          </button>
        )
      )}
      <span className="ml-auto truncate touch:hidden">
        {span && (
          <>
            <span className="font-mono">{visibleToken(span.text)}</span> {percent(span.chosenProb)}, {span.entropy.toFixed(2)} nats
          </>
        )}
      </span>
      <span className="touch:hidden" title={engine === "opaque-range" ? "Native textarea painted with CSS highlights" : "Fallback editor"}>{engine === "opaque-range" ? "OpaqueRange" : engine === "codemirror" ? "CodeMirror" : ""}</span>
      <span className={`touch:ml-auto ${saved === "off" ? "text-danger" : ""}`}>{saved === "off" ? "Not saved" : saved === "saving" ? "Saving\u2026" : "Saved"}</span>
    </footer>
  );
}

export function Toasts() {
  const toasts = useStore((s) => s.toasts);
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-16 z-50 flex flex-col items-center gap-2" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className="pop pointer-events-auto flex max-w-[min(560px,calc(100vw-32px))] items-start gap-3 py-2 pr-2 pl-3.5" data-tone={t.tone} data-testid="toast">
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
