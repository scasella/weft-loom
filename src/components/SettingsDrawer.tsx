import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { type BenchmarkResult, benchmark } from "../engine/benchmark";
import { detectOpaqueRange } from "../engine/detect";
import type { EngineName } from "../engine/types";
import { BROWSER_MODELS, type BrowserModelId } from "../providers/browser/models";
import { browserEngine, webGpuProblem } from "../providers/browser/provider";
import { PRESETS, type ServerConfig, type ServerKind } from "../providers/openai";
import type { CheckResult } from "../providers/types";
import { motion } from "../relief/motion";
import { HAS_RELAY, makeProvider, type Settings } from "../state/settings";
import { store } from "../state/store";
import { useStore } from "../state/useStore";
import { Keys, Slider } from "./Chrome";
import { Icon } from "./Icon";
import { Modal } from "./Modal";

const NOTES: Record<ServerKind, string> = {
  llama: "Streams with full probabilities. Rescoring works step by step, because llama-server does not return prompt logprobs.",
  mlx: "Runs in short bursts, because mlx_lm.server leaves probabilities out of its streams. Up to 10 alternatives. Rescoring is not available.",
  vllm: "Streams with full probabilities. Rescoring uses echo.",
  custom: "Any OpenAI-compatible server. Rescoring needs echo with logprobs on /v1/completions.",
};

export function SettingsDrawer({ engine }: { engine: EngineName | null }) {
  const s = useStore((x) => x.settings);
  const close = () => store.openPanel(null);
  const set = (p: Partial<Settings>) => store.settings(p);
  const sampling = (p: Partial<Settings["sampling"]>) => set({ sampling: { ...s.sampling, ...p } });
  return (
    <Modal label="Settings" onClose={close} className="my-0 mr-0 ml-auto h-dvh max-h-none w-[min(440px,100vw)] max-w-none overflow-y-auto rounded-none p-0 dock:w-1/2 dock:[[data-theme=dark]_&]:backdrop:bg-black/10">
      <header className="sticky top-0 z-10 flex items-center card shadow-[inset_1px_1px_1px_var(--rim-lit),inset_-1px_0_2px_var(--rim-dim)] px-5 pt-3 pb-2 touch:py-1">
        <h2 className="text-[17px] font-semibold">Settings</h2>
        <button className="btn ml-auto px-1.5" onClick={close} aria-label="Close settings"><Icon name="close" /></button>
      </header>
      <div className="flex flex-col gap-7 px-5 py-5">
        <Section title="Model">
          <Choice label="Source" value={s.provider} options={[["demo", "Demo"], ["browser", "This tab"], ["server", "Server"]]} onChange={(provider) => set({ provider })} />
          {s.provider === "demo" ? (
            <p className="text-ink-2">Replays output recorded from Qwen2.5-1.5B, so everything works with no server. Away from the recorded branches, its text and scores are simulated.</p>
          ) : s.provider === "browser" ? (
            <InBrowser model={s.browserModel} onChange={(browserModel) => set({ browserModel })} />
          ) : (
            <Server cfg={s.server} onChange={(p) => set({ server: { ...s.server, ...p } })} />
          )}
        </Section>
        <Section title="Generation">
          <Row><Slider width={150} label="Temperature" value={s.sampling.temperature} min={0} max={2} step={0.05} format={(v) => v.toFixed(2)} onChange={(temperature) => sampling({ temperature })} /></Row>
          <Row><Slider width={150} label="Top P" value={s.sampling.topP} min={0.05} max={1} step={0.01} format={(v) => v.toFixed(2)} onChange={(topP) => sampling({ topP })} /></Row>
          <Row><Slider width={150} label="Min P" value={s.sampling.minP} min={0} max={0.5} step={0.01} format={(v) => v.toFixed(2)} onChange={(minP) => sampling({ minP })} /></Row>
          <Row><Slider width={150} label="Length" value={s.sampling.maxTokens} min={8} max={1024} step={8} format={(v) => `${v} tok`} onChange={(maxTokens) => sampling({ maxTokens })} /></Row>
          <Row><Slider width={150} label="Alternatives" value={s.sampling.topLogprobs} min={2} max={20} step={1} format={String} onChange={(topLogprobs) => sampling({ topLogprobs })} /></Row>
        </Section>
        <Section title="Auto-pause on fork">
          <Choice label="Pause while writing" value={s.autoPause.on ? "on" : "off"} options={[["off", "Off"], ["on", "On"]]} onChange={(v) => set({ autoPause: { ...s.autoPause, on: v === "on" } })} />
          <Row><Slider width={150} label="Entropy above" value={s.autoPause.entropy} min={0.5} max={2.3} step={0.05} format={(v) => `${v.toFixed(2)} nats`} onChange={(entropy) => set({ autoPause: { ...s.autoPause, entropy } })} /></Row>
          <Row><Slider width={150} label="or top-1 below" value={s.autoPause.minTop1} min={0} max={0.9} step={0.05} format={(v) => (v ? `${Math.round(v * 100)}%` : "off")} onChange={(minTop1) => set({ autoPause: { ...s.autoPause, minTop1 } })} /></Row>
        </Section>
        <Section title="Appearance">
          <Choice label="Theme" value={s.theme} options={[["system", "System"], ["light", "Light"], ["dark", "Dark"]]} onChange={(theme) => set({ theme })} />
          <Choice label="Text" value={s.font} options={[["sans", "Sans"], ["mono", "Mono"]]} onChange={(font) => set({ font })} />
          <Choice label="Spelling" value={s.spellcheck ? "on" : "off"} options={[["off", "Off"], ["on", "On"]]} onChange={(v) => set({ spellcheck: v === "on" })} />
          <MovingLight wanted={s.movingLight} onChange={(movingLight) => set({ movingLight })} />
        </Section>
        <EngineSection engine={engine} pref={s.engine} />
      </div>
    </Modal>
  );
}

const calm = matchMedia("(prefers-reduced-motion: reduce)");
const onCalm = (f: () => void) => {
  calm.addEventListener("change", f);
  return () => calm.removeEventListener("change", f);
};

/** A prototype. It says On only while the light can really move, and otherwise why it cannot. */
function MovingLight({ wanted, onChange }: { wanted: boolean; onChange: (on: boolean) => void }) {
  const { state, last } = useSyncExternalStore(motion.subscribe, motion.get);
  const reduced = useSyncExternalStore(onCalm, () => calm.matches);
  const pick = (v: "on" | "off") => {
    if (v === "on") void motion.ask(); // first, while this still counts as a tap
    onChange(v === "on");
  };
  const note = reduced
    ? "Off, because your device is set to reduce motion."
    : !wanted
      ? "A prototype: the light on the tiles moves a little as you turn the phone. The words stay still."
      : state === "refused"
        ? "Your browser did not allow it. Safari asks again after you close it completely and reopen it."
        : state === "silent"
          ? "This device does not report how it is held."
          : state === "ask"
            ? "Your browser wants to be asked again. Choose On to allow it."
            : last
              ? `Last time it moved: ${Math.round(last.fps)} pictures a second, the longest wait ${Math.round(last.worst)} ms.`
              : "Turn the phone a little, and watch the shadows.";
  return (
    <>
      <Choice label="Moving light" value={wanted && state === "on" && !reduced ? "on" : "off"} options={[["off", "Off"], ["on", "On"]]} disabled={reduced ? ["on"] : []} onChange={pick} />
      <p className="text-ink-2" role="status">{note}</p>
    </>
  );
}

function EngineSection({ engine, pref }: { engine: EngineName | null; pref: Settings["engine"] }) {
  const support = detectOpaqueRange();
  const [results, setResults] = useState<BenchmarkResult[]>([]);
  const [busy, setBusy] = useState(false);
  const measure = async () => {
    const surface = store.surface;
    if (!surface) return;
    setBusy(true);
    store.stopAll();
    const sel = surface.getSelection();
    try {
      const r = await benchmark(surface, document);
      setResults((old) => [...old.filter((x) => x.engine !== r.engine), r]);
    } finally {
      // Put the real document back: a fresh node reference makes the surface resync.
      surface.setValue(store.active.text);
      store.patchMeta(store.active.id, {});
      surface.setSelection(sel.start, sel.end);
      setBusy(false);
    }
  };
  const rows: [string, (r: BenchmarkResult) => string][] = [
    ["Threshold change", (r) => `${r.rebucketMs.toFixed(1)} ms`],
    ["Lens switch", (r) => `${r.lensMs.toFixed(1)} ms`],
    ["Append a token", (r) => `${r.appendMs.toFixed(1)} ms`],
    ["Find a token", (r) => `${(r.lookupMs * 1000).toFixed(2)} \u00b5s`],
    ["DOM nodes in editor", (r) => String(r.domNodes)],
  ];
  return (
    <Section title="Engine">
      <Choice
        label="Renderer"
        value={engine ?? "codemirror"}
        options={[["opaque-range", "OpaqueRange"], ["codemirror", "CodeMirror"]]}
        disabled={support.supported ? [] : ["opaque-range"]}
        onChange={(v) => store.settings({ engine: v === "opaque-range" ? "auto" : v })}
      />
      <p className="text-ink-2">
        {!support.supported ? `${support.reason} Weft is using the CodeMirror fallback.` : pref === "codemirror" ? "Using the fallback editor by choice." : "Using a native textarea with CSS highlights."}
      </p>
      <button className="key self-start" disabled={busy} onClick={() => void measure()} data-testid="benchmark">
        {busy ? "Measuring\u2026" : "Benchmark with 10,000 tokens"}
      </button>
      {results.length > 0 && (
        <table className="w-full tabular-nums" data-testid="benchmark-results">
          <thead className="text-left text-[13px] text-ink-3">
            <tr><th />{results.map((r) => <th key={r.engine} className="pb-1 text-right font-normal">{r.engine === "opaque-range" ? "OpaqueRange" : "CodeMirror"}</th>)}</tr>
          </thead>
          <tbody>
            {rows.map(([label, f]) => (
              <tr key={label} className="border-t border-line"><td className="py-1 text-ink-2">{label}</td>{results.map((r) => <td key={r.engine} className="text-right">{f(r)}</td>)}</tr>
            ))}
          </tbody>
        </table>
      )}
    </Section>
  );
}

const megabytes = (n: number) => `${Math.round(n / 1e6)} MB`;

function InBrowser({ model, onChange }: { model: BrowserModelId; onChange: (m: BrowserModelId) => void }) {
  const engine = useSyncExternalStore(browserEngine.subscribe, browserEngine.get);
  const [problem, setProblem] = useState<string | null>(null);
  const [saved, setSaved] = useState<boolean | null>(null);
  const spec = BROWSER_MODELS[model];
  const here = engine.model === model ? engine.status : "idle";
  useEffect(() => void webGpuProblem().then(setProblem), []);
  useEffect(() => {
    let current = true;
    void browserEngine.isDownloaded(model).then((x) => current && setSaved(x));
    return () => void (current = false);
  }, [model, here]);
  if (problem) return <p className="text-ink-2" role="status">{problem} The demo and a local server still work.</p>;
  return (
    <>
      <p className="text-ink-2">A small model on your own graphics card, through WebGPU. Your text stays on this computer. Every token is fully scored, and edits can be rescored.</p>
      <Choice label="Model" value={model} options={(Object.keys(BROWSER_MODELS) as BrowserModelId[]).map((k) => [k, BROWSER_MODELS[k].label.replace("SmolLM2 ", "")])} onChange={onChange} />
      <p className="text-ink-2">{spec.label}, {megabytes(spec.bytes)}. {spec.note}</p>
      {here === "loading" ? (
        <div className="flex flex-col gap-1.5" role="status">
          <div className="h-1.5 overflow-hidden rounded-full bg-line" role="progressbar" aria-label="Model download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Math.round((engine.loaded / spec.bytes) * 100))}>
            <div className="h-full rounded-full bg-accent transition-[width]" style={{ width: `${Math.min(100, (engine.loaded / spec.bytes) * 100)}%` }} />
          </div>
          <div className="flex items-center text-[13px] text-ink-3 tabular-nums">
            {!saved && engine.loaded < spec.bytes ? `${megabytes(engine.loaded)} of ${megabytes(spec.bytes)}` : "Starting the model\u2026"}
            <button className="btn ml-auto" onClick={() => browserEngine.stop()}>Cancel</button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-3">
          {here === "ready" ? (
            <span role="status" className="text-ink-2">Ready. Press Continue to write with it.</span>
          ) : (
            <button className="key shrink-0" disabled={saved === null} onClick={() => void browserEngine.load(model).catch(() => {})} data-testid="load-model">
              {saved ? "Start model" : `Download ${megabytes(spec.bytes)}`}
            </button>
          )}
          {saved && <button className="btn ml-auto" onClick={() => void browserEngine.forget(model).then(() => setSaved(false))}>Delete download</button>}
        </div>
      )}
      {here === "failed" && <p role="alert" className="text-danger">{engine.error}</p>}
      {!saved && here === "idle" && <p className="text-[13px] text-ink-3">Comes from huggingface.co once, and is then kept in this browser.</p>}
    </>
  );
}

function Server({ cfg, onChange }: { cfg: ServerConfig; onChange: (p: Partial<ServerConfig>) => void }) {
  const [check, setCheck] = useState<CheckResult | "busy" | null>(null);
  const run = useRef<AbortController | null>(null);
  const change = (p: Partial<ServerConfig>) => {
    run.current?.abort();
    setCheck(null);
    onChange(p);
  };
  const test = async () => {
    run.current?.abort();
    const ctl = (run.current = new AbortController());
    setCheck("busy");
    const r = await makeProvider(store.get().settings).check(AbortSignal.any([ctl.signal, AbortSignal.timeout(8000)]));
    if (ctl.signal.aborted) return;
    setCheck(r);
    if (r.ok && !cfg.model && r.models.length === 1 && cfg.kind !== "mlx") onChange({ model: r.models[0] });
  };
  return (
    <>
      <label className="flex flex-col gap-1 text-ink-2">
        Server
        <select className="field" value={cfg.kind} onChange={(e) => { const kind = e.target.value as ServerKind; change({ kind, baseUrl: PRESETS[kind].baseUrl, model: "" }); }}>
          {(Object.keys(PRESETS) as ServerKind[]).map((k) => <option key={k} value={k}>{PRESETS[k].label}</option>)}
        </select>
      </label>
      <p className="text-ink-2">{NOTES[cfg.kind]}</p>
      <label className="flex flex-col gap-1 text-ink-2">
        Base URL
        <input className="field" value={cfg.baseUrl} spellCheck={false} onChange={(e) => change({ baseUrl: e.target.value })} />
      </label>
      <label className="flex flex-col gap-1 text-ink-2">
        Model
        <input className="field" value={cfg.model} list="weft-models" placeholder="The server's default" spellCheck={false} onChange={(e) => onChange({ model: e.target.value })} />
        <datalist id="weft-models">{check && check !== "busy" && check.models.map((m) => <option key={m} value={m} />)}</datalist>
      </label>
      {(cfg.kind === "custom" || cfg.kind === "vllm") && (
        <label className="flex flex-col gap-1 text-ink-2">
          API key
          <input className="field" type="password" autoComplete="off" value={cfg.apiKey ?? ""} placeholder="Optional" onChange={(e) => change({ apiKey: e.target.value || undefined })} />
          <span className="text-[13px] text-ink-3">Kept in this tab only, and never exported.</span>
        </label>
      )}
      <Choice label="Endpoint" value={cfg.mode} options={[["completions", "Completions"], ["chat", "Chat"]]} onChange={(mode) => change({ mode })} />
      {cfg.mode === "chat" && (
        <label className="flex flex-col gap-1 text-ink-2">
          Instruction before the text
          <textarea className="field h-16 py-1.5" value={cfg.chatInstruction} onChange={(e) => onChange({ chatInstruction: e.target.value })} />
        </label>
      )}
      {!HAS_RELAY && <p className="text-ink-2">This page calls the server directly, so the server has to allow requests from other sites. Your browser may also ask to let this page reach your local network.</p>}
      {HAS_RELAY && <Choice label="Requests" value={cfg.relay ? "relay" : "direct"} options={[["relay", "Through relay"], ["direct", "Direct"]]} onChange={(v) => change({ relay: v === "relay" })} />}
      <div className="flex items-center gap-3">
        <button className="key shrink-0" onClick={() => void test()} disabled={check === "busy"}>{check === "busy" ? "Testing\u2026" : "Test connection"}</button>
        {check && check !== "busy" && <span role="status" className={check.ok ? "text-ink-2" : "text-danger"}>{check.detail}</span>}
      </div>
    </>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex flex-col gap-3">
      <h3 className="text-[15px] font-semibold">{title}</h3>
      {children}
    </section>
  );
}

const Row = ({ children }: { children: ReactNode }) => <div className="[&>label]:justify-between [&>label]:gap-3 [&_input]:ml-auto [&_span]:text-right">{children}</div>;

function Choice<T extends string>({ label, value, options, onChange, disabled = [] }: { label: string; value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: T[] }) {
  return (
    <div className="flex items-center justify-between gap-3">
      <span className="text-ink-2">{label}</span>
      <Keys label={label} value={value} options={options.map(([id, text]) => ({ id, text, disabled: disabled.includes(id) }))} onPick={onChange} className="[&_button]:h-9 [&_button]:px-3.5 [&_button]:text-[14px] touch:[&_button]:h-10" />
    </div>
  );
}
