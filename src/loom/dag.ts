import { TokenNewlines } from "./newlines";
import {
  clipRanges,
  commonPrefixLength,
  countSpansEndingBy,
  diffText,
  editRanges,
  invalidateFrom,
  makeSpan,
  overlapsRange,
  scoredUntil,
  snapToCodePoint,
} from "./spans";
import type { Loom, LoomNode, NodeMeta, ScoredToken, TokenCandidate, TokenSource, TokenSpan } from "./types";

/*
 * All operations are pure: they return a new Loom and never modify the old one.
 *
 * Invariant kept by every operation, for each child c of p:
 *   c.text.slice(0, c.forkCharOffset) === p.text.slice(0, c.forkCharOffset)
 */

export const DEFAULT_META: NodeMeta = { model: "none", temperature: 0.8, topP: 1 };

let lastTime = 0;
/** Strictly increasing so siblings made in the same millisecond keep their order. */
function now(): number {
  lastTime = Math.max(Date.now(), lastTime + 1);
  return lastTime;
}

export function newId(): string {
  return crypto.randomUUID().slice(0, 13).replace("-", "");
}

export function createLoom(text = "", title = "Untitled loom", meta: Partial<NodeMeta> = {}): Loom {
  const root: LoomNode = {
    id: newId(),
    parentId: null,
    childrenIds: [],
    createdAt: now(),
    forkCharOffset: null,
    text,
    spans: [],
    scoredUntilOffset: 0,
    human: text ? [{ start: 0, end: text.length }] : [],
    meta: { ...DEFAULT_META, label: "Root", ...meta },
  };
  return { version: 1, id: newId(), title, rootId: root.id, activeId: root.id, nodes: { [root.id]: root } };
}

export function getNode(loom: Loom, id: string): LoomNode {
  const n = loom.nodes[id];
  if (!n) throw new Error(`unknown node ${id}`);
  return n;
}

export const activeNode = (loom: Loom): LoomNode => getNode(loom, loom.activeId);

function put(loom: Loom, ...nodes: LoomNode[]): Loom {
  const next = { ...loom.nodes };
  for (const n of nodes) next[n.id] = n;
  return { ...loom, nodes: next };
}

export function setActive(loom: Loom, id: string): Loom {
  getNode(loom, id);
  return loom.activeId === id ? loom : { ...loom, activeId: id };
}

export function patchMeta(loom: Loom, id: string, meta: Partial<NodeMeta>): Loom {
  const n = getNode(loom, id);
  return put(loom, { ...n, meta: { ...n.meta, ...meta } });
}

export interface ForkResult {
  loom: Loom;
  id: string;
}

/**
 * New branch sharing `sourceId`'s text up to `offset`.
 *
 * If the offset is at or before the point where the source itself diverged, the
 * shared prefix belongs to an ancestor, so the branch attaches there. That keeps
 * alternatives at one position in a single flat sibling set.
 */
export function forkAt(loom: Loom, sourceId: string, offset: number, meta: Partial<NodeMeta> = {}): ForkResult {
  const source = getNode(loom, sourceId);
  const at = snapToCodePoint(source.text, offset);
  let parent = source;
  while (parent.parentId !== null && at <= (parent.forkCharOffset ?? 0)) parent = getNode(loom, parent.parentId);

  // A fork inside a token keeps the prefix but not that token's score.
  const spans = invalidateFrom(source.spans, at);
  const child: LoomNode = {
    id: newId(),
    parentId: parent.id,
    childrenIds: [],
    createdAt: now(),
    forkCharOffset: at,
    text: source.text.slice(0, at),
    spans,
    scoredUntilOffset: scoredUntil(spans),
    human: clipRanges(source.human, at),
    meta: { ...source.meta, label: undefined, pinned: undefined, dirty: undefined, ...meta },
  };
  return {
    loom: put(loom, child, { ...parent, childrenIds: [...parent.childrenIds, child.id] }),
    id: child.id,
  };
}

/** Append decoded tokens to a node. */
export function appendTokens(loom: Loom, id: string, tokens: ScoredToken[], source: TokenSource = "model"): Loom {
  if (!tokens.length) return loom;
  const n = getNode(loom, id);
  let text = n.text;
  const spans = n.spans.slice();
  // Tokens after an unscored stretch still carry valid data for the text that was
  // actually sent, so they are kept. Spans may have gaps; gaps paint as unscored.
  const lf = new TokenNewlines();
  for (const raw of tokens) {
    const tok = { ...raw, text: lf.convert(raw.text) };
    if (!tok.text) continue;
    if (tok.scored !== false) spans.push(makeSpan(tok, spans.length, text.length, source));
    text += tok.text;
  }
  return put(loom, {
    ...n,
    text,
    spans,
    scoredUntilOffset: scoredUntil(spans),
    meta: { ...n.meta, dirty: undefined },
  });
}

/** Sibling branch where the clicked token is replaced by one of its alternatives. */
export function spliceToken(loom: Loom, id: string, spanIndex: number, alt: TokenCandidate, meta: Partial<NodeMeta> = {}): ForkResult {
  const n = getNode(loom, id);
  const span = n.spans[spanIndex];
  if (!span) throw new Error(`no token ${spanIndex} in node ${id}`);
  return forkWithToken(loom, id, span.start, alt, span.topK, meta);
}

/** Fork at `offset` and seed the branch with one candidate from the distribution at that position. */
export function forkWithToken(
  loom: Loom,
  id: string,
  offset: number,
  alt: TokenCandidate,
  topK: TokenCandidate[],
  meta: Partial<NodeMeta> = {},
): ForkResult {
  const f = forkAt(loom, id, offset, meta);
  const tok: ScoredToken = { text: alt.token, logprob: alt.logprob, topK };
  if (alt.tokenId !== undefined) tok.tokenId = alt.tokenId;
  return { loom: appendTokens(f.loom, f.id, [tok], "human-spliced"), id: f.id };
}

export interface EditResult {
  loom: Loom;
  /** Node now holding the edited text: a new working fork, or the same node */
  id: string;
  forked: boolean;
  editOffset: number;
}

/**
 * Apply a user edit. If it would destroy generated tokens or break a child's
 * shared prefix, the original stays and the edit lands in a new working fork.
 * Later edits to that fork are applied in place, so typing makes one node.
 */
export function applyEdit(loom: Loom, id: string, newText: string): EditResult {
  const n = getNode(loom, id);
  if (newText === n.text) return { loom, id, forked: false, editOffset: newText.length };
  const edit = diffText(n.text, newText);
  const spans = invalidateFrom(n.spans, edit.start);
  const breaksChild = n.childrenIds.some((c) => (getNode(loom, c).forkCharOffset ?? 0) > edit.start);
  const losesTokens = spans.length < n.spans.length;
  const patch = { text: newText, spans, scoredUntilOffset: scoredUntil(spans), human: editRanges(n.human, edit) };

  if (breaksChild || (losesTokens && !n.meta.dirty)) {
    const child: LoomNode = {
      id: newId(),
      parentId: n.id,
      childrenIds: [],
      createdAt: now(),
      forkCharOffset: edit.start,
      ...patch,
      meta: { ...n.meta, label: "Edit", pinned: undefined, dirty: true },
    };
    return {
      loom: { ...put(loom, child, { ...n, childrenIds: [...n.childrenIds, child.id] }), activeId: loom.activeId === id ? child.id : loom.activeId },
      id: child.id,
      forked: true,
      editOffset: edit.start,
    };
  }

  const next: LoomNode = { ...n, ...patch };
  if (n.parentId !== null) {
    // The divergence point can only move earlier in place; typing past it leaves it alone.
    next.forkCharOffset = Math.min(n.forkCharOffset ?? 0, commonPrefixLength(getNode(loom, n.parentId).text, newText));
  }
  return { loom: put(loom, next), id, forked: false, editOffset: edit.start };
}

/**
 * Replace a node's scores with teacher-forced ones. Tokens must spell the text
 * exactly from `from`; earlier spans are kept. Provenance comes from the human
 * ranges, so model text stays "model" even though it was scored again.
 */
export function applyScores(loom: Loom, id: string, tokens: ScoredToken[], from = 0): Loom {
  const n = getNode(loom, id);
  const spans: TokenSpan[] = n.spans.slice(0, countSpansEndingBy(n.spans, from));
  let at = from;
  const spliced = new Set(n.spans.filter((s) => s.source === "human-spliced").map((s) => s.start));
  for (const tok of tokens) {
    const end = at + tok.text.length;
    if (n.text.slice(at, end) !== tok.text) {
      throw new Error(`Scores do not line up with the text at offset ${at}: server sent ${JSON.stringify(tok.text)}`);
    }
    if (tok.text && tok.scored !== false) {
      const source: TokenSource = overlapsRange(n.human, at, end) ? "human-rescored" : spliced.has(at) ? "human-spliced" : "model";
      spans.push(makeSpan(tok, spans.length, at, source));
    }
    at = end;
  }
  if (at !== n.text.length) throw new Error(`Scores cover ${at} of ${n.text.length} characters`);
  return put(loom, { ...n, spans, scoredUntilOffset: scoredUntil(spans), meta: { ...n.meta, dirty: undefined } });
}

// --- navigation ---------------------------------------------------------------

export function pathToRoot(loom: Loom, id: string): string[] {
  const path: string[] = [];
  for (let cur: string | null = id; cur !== null; cur = getNode(loom, cur).parentId) path.push(cur);
  return path.reverse();
}

export interface SiblingGroup {
  parentId: string;
  /** Shared divergence offset */
  offset: number;
  /** The parent (its own continuation) first, then every branch leaving at this offset */
  memberIds: string[];
  /** Position of the current lineage within memberIds */
  index: number;
}

/** Every fork point crossed by a node's text, ordered by offset. */
export function siblingGroups(loom: Loom, id: string): SiblingGroup[] {
  const path = pathToRoot(loom, id);
  const groups: SiblingGroup[] = [];
  path.forEach((pid, i) => {
    const p = getNode(loom, pid);
    const nextId = path[i + 1];
    const limit = nextId ? (getNode(loom, nextId).forkCharOffset ?? 0) : Infinity;
    const byOffset = new Map<number, string[]>();
    for (const cid of p.childrenIds) {
      const off = getNode(loom, cid).forkCharOffset ?? 0;
      if (off <= limit) byOffset.set(off, [...(byOffset.get(off) ?? []), cid]);
    }
    for (const [offset, kids] of byOffset) {
      kids.sort((a, b) => getNode(loom, a).createdAt - getNode(loom, b).createdAt);
      // A parent with nothing after the fork has no continuation of its own to compare.
      const parentContinues = p.text.length > offset || pid === id;
      const memberIds = parentContinues ? [pid, ...kids] : kids;
      const self = offset === limit && nextId ? nextId : pid;
      const index = memberIds.indexOf(self);
      if (index >= 0) groups.push({ parentId: pid, offset, memberIds, index });
    }
  });
  return groups.sort((a, b) => a.offset - b.offset);
}

/** The fork point governing the text at `caret`: the last one at or before it. */
export function siblingsAtCaret(loom: Loom, id: string, caret: number): SiblingGroup | null {
  let found: SiblingGroup | null = null;
  for (const g of siblingGroups(loom, id)) {
    if (g.memberIds.length < 2) continue;
    if (g.offset <= caret) found = g;
  }
  return found;
}

export function descendants(loom: Loom, id: string): string[] {
  const out: string[] = [];
  const stack = [...getNode(loom, id).childrenIds];
  while (stack.length) {
    const c = stack.pop()!;
    out.push(c);
    stack.push(...getNode(loom, c).childrenIds);
  }
  return out;
}

export function deleteBranch(loom: Loom, id: string): Loom {
  const n = getNode(loom, id);
  if (n.parentId === null) throw new Error("The root cannot be deleted");
  const gone = new Set([id, ...descendants(loom, id)]);
  const nodes = Object.fromEntries(Object.entries(loom.nodes).filter(([k]) => !gone.has(k)));
  const p = nodes[n.parentId];
  nodes[p.id] = { ...p, childrenIds: p.childrenIds.filter((c) => c !== id) };
  return { ...loom, nodes, activeId: gone.has(loom.activeId) ? p.id : loom.activeId };
}

/** Exact offset where two nodes' texts part. */
export function divergence(loom: Loom, a: string, b: string): number {
  return commonPrefixLength(getNode(loom, a).text, getNode(loom, b).text);
}

/** Mean entropy of the tokens a node added after its fork (or of all of them, for the root). */
export function meanEntropy(node: LoomNode): number | null {
  const own = node.spans.slice(countSpansEndingBy(node.spans, node.forkCharOffset ?? 0));
  return own.length ? own.reduce((s, t) => s + t.entropy, 0) / own.length : null;
}
