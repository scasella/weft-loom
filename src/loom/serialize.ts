import { mapRanges, normalizeOffsets } from "./newlines";
import { assertAligned, scoredUntil } from "./spans";
import type { Loom, LoomNode, TokenSpan } from "./types";

export const FORMAT = "weft.loom";

export function exportLoom(loom: Loom): string {
  return JSON.stringify({ format: FORMAT, ...loom });
}

const fail = (msg: string): never => {
  throw new Error(`Not a valid .loom.json: ${msg}`);
};
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const isNum = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const isStr = (v: unknown): v is string => typeof v === "string";

function checkSpan(v: unknown, where: string): TokenSpan {
  if (!isObj(v)) return fail(`${where} is not an object`);
  for (const k of ["index", "start", "end", "chosenLogprob", "chosenProb", "entropy", "top1Top2Margin"]) {
    if (!isNum(v[k])) fail(`${where}.${k} is not a number`);
  }
  if (!isStr(v.text)) fail(`${where}.text is not a string`);
  if (!["model", "human-rescored", "human-spliced"].includes(v.source as string)) fail(`${where}.source is unknown`);
  if (!Array.isArray(v.topK)) return fail(`${where}.topK is not a list`);
  for (const c of v.topK) if (!isObj(c) || !isStr(c.token) || !isNum(c.logprob) || !isNum(c.prob)) fail(`${where}.topK has a bad candidate`);
  const span = v as unknown as TokenSpan;
  return isNum(v.residual) ? span : { ...span, residual: Math.max(0, 1 - span.topK.reduce((s, c) => s + c.prob, 0)) };
}

/** Parse and fully validate an exported loom. Throws a readable error instead of loading bad data. */
export function importLoom(json: string): Loom {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return fail("it is not JSON");
  }
  if (!isObj(raw) || raw.format !== FORMAT) return fail("the format marker is missing");
  if (raw.version !== 1) fail(`version ${String(raw.version)} is not supported`);
  if (!isStr(raw.rootId) || !isStr(raw.activeId) || !isStr(raw.id) || !isObj(raw.nodes)) return fail("a top-level field is missing");

  const nodes: Record<string, LoomNode> = Object.create(null);
  for (const [id, v] of Object.entries(raw.nodes)) {
    if (!isObj(v) || v.id !== id || !isStr(v.text) || !Array.isArray(v.spans) || !Array.isArray(v.childrenIds) || !isObj(v.meta) || !isNum(v.createdAt)) {
      return fail(`node ${id} is malformed`);
    }
    if (v.human !== undefined && !(Array.isArray(v.human) && v.human.every((r) => isObj(r) && isNum(r.start) && isNum(r.end)))) fail(`node ${id} has bad human ranges`);
    const spans = v.spans.map((s, i) => checkSpan(s, `node ${id} token ${i}`));
    try {
      assertAligned(v.text, spans);
    } catch (e) {
      fail(`node ${id}: ${(e as Error).message}`);
    }
    const human = (v.human as LoomNode["human"]) ?? spans.filter((s) => s.source === "human-rescored").map((s) => ({ start: s.start, end: s.end }));
    // Files written elsewhere may contain CRLF; see newlines.ts.
    const { text, map } = normalizeOffsets(v.text);
    const lf = v.text === text ? spans : spans
      .map((s) => ({ ...s, start: map(s.start), end: map(s.end), text: text.slice(map(s.start), map(s.end)) }))
      .filter((s) => s.end > s.start)
      .map((s, index) => ({ ...s, index }));
    const node = v as unknown as LoomNode;
    nodes[id] = {
      ...node,
      text,
      spans: lf,
      scoredUntilOffset: scoredUntil(lf),
      forkCharOffset: isNum(v.forkCharOffset) ? map(v.forkCharOffset) : null,
      human: mapRanges(human, map),
    };
  }

  if (!nodes[raw.rootId] || !nodes[raw.activeId]) fail("the root or active node is missing");
  // Walk from the root: every node must be reached exactly once, with matching links and prefixes.
  const seen = new Set<string>();
  const stack = [raw.rootId];
  if (nodes[raw.rootId].parentId !== null) fail("the root has a parent");
  while (stack.length) {
    const id = stack.pop()!;
    if (seen.has(id)) fail(`node ${id} is reachable twice`);
    seen.add(id);
    for (const c of nodes[id].childrenIds) {
      const child = nodes[c];
      if (!child || child.parentId !== id) return fail(`the link from ${id} to ${c} is broken`);
      const f = child.forkCharOffset;
      if (!isNum(f) || child.text.slice(0, f) !== nodes[id].text.slice(0, f)) fail(`node ${c} does not share its parent's prefix`);
      stack.push(c);
    }
  }
  if (seen.size !== Object.keys(nodes).length) fail("some nodes are not connected to the root");
  return { version: 1, id: raw.id, title: isStr(raw.title) ? raw.title : "Imported loom", rootId: raw.rootId, activeId: raw.activeId, nodes: { ...nodes } };
}
