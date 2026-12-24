import { revealTurn } from "../engine/turn";
import type { EditorSurfaceAdapter } from "../engine/types";
import {
  activeNode, appendTokens, applyEdit, applyScores, createLoom, deleteBranch, descendants, forkAt, forkWithToken, getNode, patchMeta, pathToRoot, setActive, type SiblingGroup, siblingGroups, siblingsAtCaret, spliceToken,
} from "../loom/dag";
import { createDemoLoom } from "../loom/demo";
import type { Lens } from "../loom/lenses";
import { distributionStats } from "../loom/math";
import { lfStream } from "../loom/newlines";
import { loadLoom, saveLoom } from "../loom/persist";
import { importLoom } from "../loom/serialize";
import { findSpanIndex, partingWord, spanAtCaret } from "../loom/spans";
import type { Loom, LoomNode, NodeMeta, ScoredToken, TokenCandidate, TokenSpan } from "../loom/types";
import { RescoreUnsupportedError } from "../providers/types";
import { loadSettings, makeProvider, saveSettings, type Settings } from "./settings";

export interface Inspector {
  nodeId: string;
  spanIndex: number;
  /** peek follows the pointer; pinned and paused stay until dismissed and take the keyboard */
  mode: "peek" | "pinned" | "paused";
}

export interface Toast {
  id: number;
  tone: "info" | "error";
  text: string;
  action?: { label: string; run: () => void };
}

export interface AppState {
  ready: boolean;
  loom: Loom;
  settings: Settings;
  caret: number;
  /** How often another branch was put on the page. Typing that starts a branch does not count: the page stays the same. */
  turns: number;
  inspector: Inspector | null;
  /** Node ids with a live generation */
  streaming: ReadonlySet<string>;
  scoring: { nodeId: string; done: number; total: number } | null;
  toasts: Toast[];
  panel: "palette" | "settings" | "shortcuts" | null;
  /** The page is being looked at from the side. A view only: the text cannot be edited meanwhile. */
  tilted: boolean;
  /** The words stand out of the page. Not without WebGL: then colour washes say how surprising a word is. */
  raised: boolean;
  diff: { a: string; b: string } | null;
  saved: "saved" | "saving" | "off";
}

const FLUSH_MS = 16;

export class WeftStore {
  private state: AppState;
  private subs = new Set<() => void>();
  private runs = new Map<string, AbortController>();
  private buffers = new Map<string, ScoredToken[]>();
  private flushTimer: ReturnType<typeof setTimeout> | null = null;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  private scoreRun: AbortController | null = null;
  private toastId = 0;
  /** Remembers which descendant was open under each fork choice, so scrubbing away and back returns to it. */
  private resume = new Map<string, string>();
  /** The mounted editor. It is synced synchronously on every state change, so its text is current after set(). */
  surface: EditorSurfaceAdapter | null = null;

  constructor() {
    this.state = {
      ready: false,
      loom: createLoom(""),
      settings: loadSettings(),
      caret: 0,
      turns: 0,
      inspector: null,
      streaming: new Set(),
      scoring: null,
      toasts: [],
      panel: null,
      tilted: false,
      raised: false,
      diff: null,
      saved: "saved",
    };
  }

  get = () => this.state;
  subscribe = (cb: () => void) => {
    this.subs.add(cb);
    return () => void this.subs.delete(cb);
  };
  private set(patch: Partial<AppState>) {
    const prev = this.state;
    this.state = { ...prev, ...patch };
    if (patch.settings) saveSettings(this.state.settings);
    if (patch.loom && patch.loom !== prev.loom && this.state.ready) this.scheduleSave();
    for (const cb of [...this.subs]) cb();
  }

  // --- persistence --------------------------------------------------------------

  async init() {
    let loom: Loom | null = null;
    try {
      loom = await loadLoom();
    } catch {
      this.set({ saved: "off" });
    }
    loom ??= createDemoLoom();
    this.set({ loom, ready: true, caret: activeNode(loom).text.length });
  }

  private scheduleSave() {
    if (this.saveTimer || this.state.saved === "off") return;
    this.saveTimer = setTimeout(() => void this.save(), 500);
    if (this.state.saved !== "saving") this.state = { ...this.state, saved: "saving" };
  }

  async save() {
    if (this.saveTimer) clearTimeout(this.saveTimer);
    this.saveTimer = null;
    if (!this.state.ready || this.state.saved === "off") return;
    const { loom } = this.state;
    try {
      await saveLoom(loom);
      if (this.state.loom === loom) this.set({ saved: "saved" });
    } catch (e) {
      this.set({ saved: "off" });
      this.toast(`Autosave stopped: ${(e as Error)?.message ?? "storage is unavailable"}. Export your loom to keep it.`, "error");
    }
  }

  // --- small things ---------------------------------------------------------------

  toast(text: string, tone: Toast["tone"] = "info", action?: Toast["action"]) {
    const id = ++this.toastId;
    this.set({ toasts: [...this.state.toasts.filter((t) => t.text !== text).slice(-2), { id, tone, text, ...(action ? { action } : {}) }] });
    setTimeout(() => this.dismissToast(id), tone === "error" || text.length > 90 ? 12000 : 5000);
  }
  dismissToast(id: number) {
    if (this.state.toasts.some((t) => t.id === id)) this.set({ toasts: this.state.toasts.filter((t) => t.id !== id) });
  }
  settings(patch: Partial<Settings>) {
    this.set({ settings: { ...this.state.settings, ...patch } });
  }
  setLens(lens: Lens) {
    this.settings({ lens });
  }
  private lastLens: Lens = "surprise";
  toggleClean() {
    const { lens } = this.state.settings;
    if (lens === "clean") this.setLens(this.lastLens);
    else {
      this.lastLens = lens;
      this.setLens("clean");
      this.closeInspector();
    }
  }
  setCaret(caret: number) {
    if (caret !== this.state.caret) this.set({ caret });
  }
  setRaised(raised: boolean) {
    this.set({ raised, tilted: false });
  }
  tilt(on = !this.state.tilted) {
    if (on !== this.state.tilted && this.state.raised) this.set({ tilted: on, ...(on ? { inspector: null } : {}) });
  }
  openPanel(panel: AppState["panel"]) {
    this.set({ panel, ...(panel ? { inspector: null } : {}) });
  }
  openDiff(a: string, b: string) {
    if (a !== b) this.set({ diff: { a, b }, panel: null, inspector: null });
  }
  closeDiff() {
    this.set({ diff: null });
  }
  get active(): LoomNode {
    return activeNode(this.state.loom);
  }
  private provider() {
    return makeProvider(this.state.settings);
  }
  private nodeMeta(): Partial<NodeMeta> {
    const { sampling } = this.state.settings;
    return { label: undefined, model: this.provider().model, temperature: sampling.temperature, topP: sampling.topP, minP: sampling.minP };
  }

  // --- navigation -------------------------------------------------------------------

  activate(id: string, caret?: number) {
    if (!this.state.loom.nodes[id]) return;
    this.flush();
    this.turnTo(setActive(this.state.loom, id), caret);
  }

  /**
   * Puts the loom's active branch on the page. The words it shares with the one before stay where they are, and the
   * place where the two part is brought into view if it is not there already.
   */
  private turnTo(loom: Loom, caret = this.state.caret) {
    const was = this.active.text;
    const { text } = activeNode(loom);
    const at = Math.min(caret, text.length);
    this.set({ loom, inspector: null, caret: at, turns: this.state.turns + Number(text !== was) });
    if (!this.surface) return;
    this.surface.setSelection(at);
    if (text === was) this.surface.revealOffset(at);
    else revealTurn(this.surface, partingWord(was, text));
  }

  siblings(): SiblingGroup | null {
    return siblingsAtCaret(this.state.loom, this.state.loom.activeId, this.state.caret);
  }

  cycleSibling(step: 1 | -1) {
    const { loom, caret } = this.state;
    // From a spot before any fork, jump to the first one rather than doing nothing.
    const g = this.siblings() ?? siblingGroups(loom, loom.activeId).find((x) => x.memberIds.length > 1);
    if (!g) return this.toast("No sibling branches here yet. Pick an alternative in the Token Inspector to make one.");
    const key = (member: string) => `${g.parentId}:${g.offset}:${member}`;
    this.resume.set(key(g.memberIds[g.index]), loom.activeId);
    const next = g.memberIds[(g.index + step + g.memberIds.length) % g.memberIds.length];
    let target = next;
    const last = this.resume.get(key(next));
    if (last && loom.nodes[last]) {
      const again = siblingGroups(loom, last).find((x) => x.parentId === g.parentId && x.offset === g.offset);
      if (again && again.memberIds[again.index] === next) target = last;
    }
    // Stay inside the stretch this fork governs, or the next press would act on a later fork.
    const later = siblingGroups(loom, target).find((x) => x.offset > g.offset && x.memberIds.length > 1);
    this.activate(target, Math.max(g.offset, Math.min(caret, later ? later.offset - 1 : caret)));
  }

  // --- editing ----------------------------------------------------------------------

  edit(text: string) {
    const { loom } = this.state;
    const id = loom.activeId;
    // Typing takes over from a running generation. Unflushed tokens never reached the page, so drop them.
    this.buffers.delete(id);
    this.stop(id);
    if (this.state.scoring?.nodeId === id) this.scoreRun?.abort();
    this.set({ loom: applyEdit(loom, id, text).loom, inspector: null, tilted: false });
  }

  // --- generation -------------------------------------------------------------------

  private setStreaming() {
    this.set({ streaming: new Set(this.runs.keys()) });
  }

  stop(id: string) {
    const run = this.runs.get(id);
    if (!run) return;
    this.runs.delete(id);
    run.abort();
    this.setStreaming();
  }
  stopAll() {
    this.flush();
    for (const run of this.runs.values()) run.abort();
    this.runs.clear();
    this.scoreRun?.abort();
    this.setStreaming();
  }

  private flush = () => {
    if (this.flushTimer) clearTimeout(this.flushTimer);
    this.flushTimer = null;
    if (!this.buffers.size) return;
    let { loom } = this.state;
    for (const [id, toks] of this.buffers) if (loom.nodes[id]) loom = appendTokens(loom, id, toks);
    this.buffers.clear();
    this.set({ loom });
  };

  private shouldPause(tok: ScoredToken): boolean {
    const { autoPause } = this.state.settings;
    if (!autoPause.on || tok.scored === false || tok.topK.length < 2) return false;
    return distributionStats(tok.topK).entropy > autoPause.entropy || tok.topK[0].prob < autoPause.minTop1;
  }

  /** Stream a continuation into a node. Resolves when it ends, is stopped, or pauses at a fork. */
  private async stream(id: string, opts: { autoPause: boolean; seed?: number }) {
    this.stop(id);
    const run = new AbortController();
    this.runs.set(id, run);
    this.setStreaming();
    const { sampling } = this.state.settings;
    const mine = () => this.runs.get(id) === run;
    let count = 0;
    try {
      const source = this.provider().generate(getNode(this.state.loom, id).text, { ...sampling, seed: opts.seed, signal: run.signal });
      for await (const tok of lfStream(source)) {
        if (!mine() || !this.state.loom.nodes[id]) break;
        count++;
        const buf = this.buffers.get(id);
        if (buf) buf.push(tok);
        else this.buffers.set(id, [tok]);
        if (opts.autoPause && this.shouldPause(tok)) {
          this.flush();
          this.stop(id);
          if (this.state.loom.activeId === id) {
            const n = this.active;
            this.set({ inspector: { nodeId: id, spanIndex: n.spans.length - 1, mode: "paused" }, caret: n.text.length });
            this.surface?.setSelection(n.text.length);
          }
          return;
        }
        this.flushTimer ??= setTimeout(this.flush, FLUSH_MS);
      }
      if (mine()) {
        this.flush();
        if (!count && !run.signal.aborted) this.toast("The model ended here without adding anything.");
      }
    } catch (e) {
      if (!run.signal.aborted) {
        this.flush();
        this.toast((e as Error).message || "Generation failed", "error", { label: "Connection settings", run: () => this.openPanel("settings") });
      }
    } finally {
      if (mine()) {
        this.runs.delete(id);
        this.setStreaming();
      }
    }
  }

  /** Continue the active branch from its end, or stop if it is already running. */
  generate() {
    const { loom, streaming } = this.state;
    const id = loom.activeId;
    if (streaming.has(id)) {
      this.flush();
      return this.stop(id);
    }
    const n = this.active;
    this.set({ inspector: null, caret: n.text.length, loom: patchMeta(loom, id, { ...this.nodeMeta(), label: n.meta.label }) });
    this.surface?.setSelection(n.text.length);
    this.surface?.revealOffset(n.text.length);
    void this.stream(id, { autoPause: true });
  }

  /** New branch from the caret: keeps everything before it and writes a different continuation. */
  branchFromCaret() {
    this.flush();
    const { loom } = this.state;
    const caret = this.surface?.getSelection().start ?? this.state.caret;
    const f = forkAt(loom, loom.activeId, caret, this.nodeMeta());
    this.set({ loom: f.loom });
    this.activate(f.id, caret);
    void this.stream(f.id, { autoPause: true });
  }

  splice(nodeId: string, spanIndex: number, alt: TokenCandidate) {
    this.flush();
    this.stop(nodeId);
    const r = spliceToken(this.state.loom, nodeId, spanIndex, alt, this.nodeMeta());
    this.set({ loom: r.loom });
    this.activate(r.id, getNode(r.loom, r.id).text.length);
    this.surface?.focus();
    void this.stream(r.id, { autoPause: true });
  }

  /**
   * Fork Top-3: parallel continuations seeded with the three likeliest tokens at a
   * position. At an unscored caret the model is asked for that distribution first.
   */
  async forkStorm(at?: { nodeId: string; spanIndex: number }) {
    this.flush();
    const nodeId = at?.nodeId ?? this.state.loom.activeId;
    const node = getNode(this.state.loom, nodeId);
    const caret = this.surface?.getSelection().start ?? this.state.caret;
    const i = at ? at.spanIndex : findSpanIndex(node.spans, caret);
    let offset = caret;
    let topK: TokenCandidate[] = [];
    if (i >= 0) {
      offset = node.spans[i].start;
      topK = node.spans[i].topK;
    } else {
      const probe = new AbortController();
      try {
        for await (const tok of this.provider().generate(node.text.slice(0, caret), { ...this.state.settings.sampling, maxTokens: 1, signal: probe.signal })) {
          topK = tok.topK;
          break;
        }
      } catch (e) {
        return this.toast((e as Error).message, "error");
      } finally {
        probe.abort();
      }
      if (this.state.loom.nodes[nodeId]?.text !== node.text) return; // edited while we asked
    }
    const picks = topK.filter((c) => c.token && !c.token.includes("\uFFFD")).slice(0, 3);
    if (!picks.length) return this.toast("No candidate tokens are known at this position.");
    if (this.runs.has(nodeId)) this.stop(nodeId);
    let { loom } = this.state;
    const ids: string[] = [];
    for (const c of picks) {
      const f = forkWithToken(loom, nodeId, offset, c, topK, this.nodeMeta());
      loom = f.loom;
      ids.push(f.id);
    }
    this.set({ loom });
    this.activate(ids[0], offset + picks[0].token.length);
    this.surface?.focus();
    ids.forEach((id, k) => void this.stream(id, { autoPause: false, seed: 1000 + k * 101 + offset }));
  }

  // --- rescoring ----------------------------------------------------------------------

  async rescore() {
    this.flush();
    const n = this.active;
    if (!n.text) return;
    this.stop(n.id);
    this.scoreRun?.abort();
    const run = (this.scoreRun = new AbortController());
    this.set({ scoring: { nodeId: n.id, done: 0, total: 0 }, inspector: null });
    try {
      const tokens = await this.provider().score(n.text, {
        topLogprobs: this.state.settings.sampling.topLogprobs,
        signal: run.signal,
        // Without any change since the last scoring, the user is asking for fresh numbers.
        known: n.scoredUntilOffset < n.text.length ? n.spans : [],
        onProgress: (done, total) => this.scoreRun === run && this.set({ scoring: { nodeId: n.id, done, total } }),
      });
      if (run.signal.aborted || this.state.loom.nodes[n.id]?.text !== n.text) return;
      this.set({ loom: applyScores(this.state.loom, n.id, tokens) });
      this.toast(`Rescored ${tokens.length} tokens with ${this.provider().label}.`);
    } catch (e) {
      if (!run.signal.aborted) this.toast((e as Error).message, e instanceof RescoreUnsupportedError ? "info" : "error");
    } finally {
      if (this.scoreRun === run) {
        this.scoreRun = null;
        this.set({ scoring: null });
      }
    }
  }

  // --- inspector ------------------------------------------------------------------------

  inspect(spanIndex: number, mode: Inspector["mode"]) {
    const id = this.state.loom.activeId;
    const cur = this.state.inspector;
    if (cur && cur.nodeId === id && cur.spanIndex === spanIndex && cur.mode === mode) return;
    this.set({ inspector: { nodeId: id, spanIndex, mode } });
  }
  inspectAtCaret() {
    const span = spanAtCaret(this.active.spans, this.surface?.getSelection().start ?? this.state.caret);
    if (span) this.inspect(span.index, "pinned");
    else this.toast("The text at the caret has no scores yet. Rescore to get them.", "info", { label: "Rescore", run: () => void this.rescore() });
  }
  inspectedSpan(): TokenSpan | null {
    const i = this.state.inspector;
    return i ? (this.state.loom.nodes[i.nodeId]?.spans[i.spanIndex] ?? null) : null;
  }
  closeInspector() {
    if (this.state.inspector) this.set({ inspector: null });
  }

  // --- tree management ------------------------------------------------------------------

  patchMeta(id: string, meta: Partial<NodeMeta>) {
    this.set({ loom: patchMeta(this.state.loom, id, meta) });
  }
  setTitle(title: string) {
    this.set({ loom: { ...this.state.loom, title } });
  }

  deleteBranch(id: string) {
    this.flush();
    const { loom } = this.state;
    const n = getNode(loom, id);
    if (n.parentId === null) return this.toast("The root branch cannot be deleted. Start a new loom instead.");
    const parentId = n.parentId;
    const ids = [id, ...descendants(loom, id)];
    const removed = ids.map((x) => loom.nodes[x]);
    for (const x of ids) this.stop(x);
    const wasActive = loom.activeId;
    this.turnTo(deleteBranch(this.state.loom, id));
    this.toast(ids.length > 1 ? `Deleted ${ids.length} branches.` : "Deleted 1 branch.", "info", {
      label: "Undo",
      run: () => {
        const cur = this.state.loom;
        const p = cur.nodes[parentId];
        // The parent may have been deleted, or edited so the branch no longer shares its prefix.
        if (!p || cur.nodes[id] || p.text.slice(0, n.forkCharOffset!) !== n.text.slice(0, n.forkCharOffset!)) return this.toast("That branch can no longer be restored.");
        const nodes = { ...cur.nodes, ...Object.fromEntries(removed.map((r) => [r.id, r])) };
        nodes[parentId] = { ...p, childrenIds: [...p.childrenIds, id] };
        const back = { ...cur, nodes };
        if (ids.includes(wasActive)) this.turnTo(setActive(back, wasActive));
        else this.set({ loom: back });
      },
    });
  }

  /** Swap the whole workspace, offering a way back. */
  replaceLoom(loom: Loom, message: string) {
    this.stopAll();
    const old = this.state.loom;
    this.resume.clear();
    this.set({ loom, inspector: null, diff: null, panel: null, caret: activeNode(loom).text.length });
    this.toast(message, "info", { label: "Undo", run: () => this.replaceLoom(old, "Restored the previous loom.") });
  }
  newLoom() {
    this.replaceLoom(createLoom(""), "Started a new loom.");
    this.surface?.focus();
  }
  openDemo() {
    this.replaceLoom(createDemoLoom(), "Opened the Demo Loom.");
  }
  async importFile(file: File) {
    try {
      this.replaceLoom(importLoom(await file.text()), `Imported ${file.name}.`);
    } catch (e) {
      this.toast((e as Error).message, "error");
    }
  }

  path(): string[] {
    return pathToRoot(this.state.loom, this.state.loom.activeId);
  }
}

export const store = new WeftStore();
