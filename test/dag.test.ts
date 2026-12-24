import { beforeEach, describe, expect, it } from "vitest";
import {
  activeNode, appendTokens, applyEdit, applyScores, createLoom, deleteBranch, divergence, forkAt, forkWithToken, getNode, siblingGroups, siblingsAtCaret, spliceToken,
} from "../src/loom/dag";
import { createDemoLoom } from "../src/loom/demo";
import { exportLoom, importLoom } from "../src/loom/serialize";
import { assertAligned } from "../src/loom/spans";
import type { Loom } from "../src/loom/types";
import { tok, toks } from "./helpers";

/** Structural invariants that must hold after any operation. */
function check(loom: Loom) {
  for (const n of Object.values(loom.nodes)) {
    assertAligned(n.text, n.spans, n.scoredUntilOffset);
    for (const c of n.childrenIds) {
      const child = getNode(loom, c);
      expect(child.parentId).toBe(n.id);
      expect(child.text.slice(0, child.forkCharOffset!)).toBe(n.text.slice(0, child.forkCharOffset!));
    }
    let prev = -1;
    for (const h of n.human) {
      expect(h.start).toBeGreaterThan(prev);
      expect(h.end).toBeGreaterThan(h.start);
      expect(h.end).toBeLessThanOrEqual(n.text.length);
      prev = h.end;
    }
  }
}
const freeze = (l: Loom) => JSON.stringify(l);

let loom: Loom;
let root: string;
beforeEach(() => {
  loom = createLoom("Once");
  root = loom.rootId;
  loom = appendTokens(loom, root, toks(" upon", " a", " time", "."));
});

describe("splice", () => {
  it("leaves the source untouched and replaces only the clicked token", () => {
    const before = freeze(loom);
    const span = getNode(loom, root).spans[2];
    const alt = span.topK[1];
    const r = spliceToken(loom, root, 2, alt);
    expect(freeze(loom)).toBe(before);
    expect(r.loom.nodes[root].text).toBe("Once upon a time.");
    expect(r.loom.nodes[root].spans).toBe(loom.nodes[root].spans);
    const child = getNode(r.loom, r.id);
    expect(child.text).toBe("Once upon a alt");
    expect(child.forkCharOffset).toBe(span.start);
    expect(child.spans.at(-1)).toMatchObject({ source: "human-spliced", text: " alt", topK: span.topK, chosenLogprob: alt.logprob });
    check(r.loom);
  });

  it("puts repeated splices at one token in one flat sibling set, with the parent first", () => {
    const a = spliceToken(loom, root, 2, tok(" x").topK[0]);
    const spanInA = getNode(a.loom, a.id).spans[2];
    const b = spliceToken(a.loom, a.id, 2, { ...spanInA.topK[0], token: " y" }); // from the sibling, not the parent
    expect(getNode(b.loom, b.id).parentId).toBe(root);
    const g = siblingsAtCaret(b.loom, b.id, getNode(b.loom, b.id).text.length)!;
    expect(g.memberIds).toEqual([root, a.id, b.id]);
    expect(g.index).toBe(2);
    check(b.loom);
  });
});

describe("sibling lookup", () => {
  it("picks the last fork at or before the caret, on every lineage", () => {
    const a = forkWithToken(loom, root, 9, tok(" b").topK[0], []);
    const deep = appendTokens(a.loom, a.id, toks(" c", " d"));
    const b = forkWithToken(deep, a.id, 13, tok(" e").topK[0], []);
    const l = b.loom;
    expect(siblingGroups(l, b.id).map((g) => [g.offset, g.memberIds[g.index]])).toEqual([[9, a.id], [13, b.id]]);
    expect(siblingsAtCaret(l, b.id, 12)!.memberIds).toEqual([root, a.id]);
    expect(siblingsAtCaret(l, b.id, 13)!.memberIds).toEqual([a.id, b.id]);
    expect(siblingsAtCaret(l, b.id, 3)).toBeNull();
    expect(siblingsAtCaret(l, root, 17)!.index).toBe(0);
  });

  it("does not count a parent that ends at the fork as an alternative", () => {
    const end = getNode(loom, root).text.length;
    const a = forkWithToken(loom, root, end, tok(" A").topK[0], []);
    const b = forkWithToken(a.loom, root, end, tok(" B").topK[0], []);
    expect(siblingsAtCaret(b.loom, a.id, end + 1)!.memberIds).toEqual([a.id, b.id]);
  });
});

describe("edits", () => {
  it("moves a destructive edit of generated text to a working fork", () => {
    const before = loom.nodes[root];
    const r = applyEdit(loom, root, "Once upon XY time.");
    expect(r.forked).toBe(true);
    expect(r.loom.nodes[root]).toMatchObject({ text: before.text, spans: before.spans });
    const n = activeNode(r.loom);
    expect(n.id).toBe(r.id);
    expect(n.spans.map((s) => s.text)).toEqual([" upon"]);
    expect(n.scoredUntilOffset).toBe(9);
    expect(n.meta.dirty).toBe(true);
    check(r.loom);
  });

  it("keeps cached scores by identity for spans before the edit", () => {
    const r = applyEdit(loom, root, "Once upon a tame.");
    expect(activeNode(r.loom).spans).toEqual(getNode(loom, root).spans.slice(0, 2));
    expect(activeNode(r.loom).spans[0]).toBe(getNode(loom, root).spans[0]);
  });

  it("makes one fork for a whole burst of typing, even if it moves backwards", () => {
    let l = loom;
    for (const t of ["Once upon a timX.", "Once upon a tiX.", "Once upXon a tiX.", "OnXce upXon a tiX."]) l = applyEdit(l, l.activeId, t).loom;
    expect(Object.keys(l.nodes)).toHaveLength(2);
    expect(activeNode(l).forkCharOffset).toBe(2);
    check(l);
  });

  it("edits in place when nothing would be lost", () => {
    const r = applyEdit(loom, root, "Once upon a time. More");
    expect(r.forked).toBe(false);
    expect(getNode(r.loom, root).spans).toHaveLength(4);
    expect(getNode(r.loom, root).human).toEqual([{ start: 0, end: 4 }, { start: 17, end: 22 }]);
  });

  it("forks rather than breaking the prefix a child depends on", () => {
    const plain = createLoom("just my own words");
    const f = forkAt(plain, plain.rootId, 10);
    const r = applyEdit(f.loom, plain.rootId, "just XX own words");
    expect(r.forked).toBe(true);
    check(r.loom);
  });

  it("forks again once a working fork has been scored", () => {
    const e = applyEdit(loom, root, "Once upon a tale.");
    const scored = applyScores(e.loom, e.id, [{ ...tok("Once"), scored: false }, ...toks(" upon", " a", " tale", ".")]);
    expect(getNode(scored, e.id).spans.map((s) => s.source)).toEqual(["model", "model", "human-rescored", "model"]);
    const again = applyEdit(scored, e.id, "Once upon a tall.");
    expect(again.forked).toBe(true);
    check(again.loom);
  });

  it("survives a random edit storm with every invariant intact", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 1103515245 + 12345) & 0x7fffffff) % n;
    let l = createDemoLoom();
    const bits = ["", "a", " word", "\n", "\u{1F991}", "\u4f60", " longer phrase"];
    for (let i = 0; i < 250; i++) {
      const ids = Object.keys(l.nodes);
      const id = ids[rnd(ids.length)];
      const n = getNode(l, id);
      const at = rnd(n.text.length + 1);
      if (i % 5 === 0 && n.spans.length) l = spliceToken(l, id, rnd(n.spans.length), tok(" alt").topK[0]).loom;
      else if (i % 7 === 0) l = appendTokens(l, id, toks(" more", "\u{1F991}"));
      else {
        const chars = [...n.text];
        const c = Math.min(at, chars.length);
        chars.splice(c, rnd(6), bits[rnd(bits.length)]);
        l = applyEdit(l, id, chars.join("")).loom;
      }
    }
    expect(Object.keys(l.nodes).length).toBeGreaterThan(40);
    check(l);
    expect(importLoom(exportLoom(l))).toEqual(JSON.parse(JSON.stringify(l)));
  });
});

it("deletes a branch with its descendants and falls back to the parent", () => {
  const a = forkAt(loom, root, 9);
  const b = forkAt(appendTokens(a.loom, a.id, toks(" q", " r")), a.id, 11);
  const l = deleteBranch({ ...b.loom, activeId: b.id }, a.id);
  expect(Object.keys(l.nodes)).toEqual([root]);
  expect(l.activeId).toBe(root);
  expect(() => deleteBranch(l, root)).toThrow();
});

it("finds the exact divergence of two branches", () => {
  const a = forkWithToken(loom, root, 9, tok(" an").topK[0], []);
  expect(divergence(a.loom, root, a.id)).toBe(11); // " a" vs " an": characters shared past the token boundary
});

describe(".loom.json", () => {
  it("round-trips the demo loom losslessly", () => {
    const demo = createDemoLoom();
    check(demo);
    expect(Object.keys(demo.nodes)).toHaveLength(7);
    expect(importLoom(exportLoom(demo))).toEqual(JSON.parse(JSON.stringify(demo)));
    expect(exportLoom(importLoom(exportLoom(demo)))).toBe(exportLoom(demo));
  });

  const broken = (f: (j: any) => void) => {
    const j = JSON.parse(exportLoom(createDemoLoom()));
    f(j);
    return () => importLoom(JSON.stringify(j));
  };
  it("refuses damaged files with a reason", () => {
    expect(() => importLoom("nope")).toThrow(/not JSON/);
    expect(() => importLoom("{}")).toThrow(/format marker/);
    expect(broken((j) => (j.version = 9))).toThrow(/version 9/);
    expect(broken((j) => (j.nodes[j.rootId].text = "X" + j.nodes[j.rootId].text))).toThrow(/document/);
    expect(broken((j) => (j.nodes[j.rootId].childrenIds = []))).toThrow(/not connected/);
    expect(broken((j) => j.nodes[j.rootId].childrenIds.push(j.rootId))).toThrow(/broken/);
    expect(broken((j) => (j.nodes[j.rootId].spans[3].topK[0].prob = "x"))).toThrow(/bad candidate/);
  });

  it("converts CRLF files and moves their offsets", () => {
    const l = createLoom("");
    const j = JSON.parse(exportLoom(appendTokens(l, l.rootId, toks("a.\n", "b"))));
    const n = j.nodes[j.rootId];
    n.text = "a.\r\nb";
    Object.assign(n.spans[0], { text: "a.\r\n", end: 4 });
    Object.assign(n.spans[1], { start: 4, end: 5 });
    const back = importLoom(JSON.stringify(j));
    expect(activeNode(back).text).toBe("a.\nb");
    expect(activeNode(back).spans.map((s) => [s.start, s.end])).toEqual([[0, 3], [3, 4]]);
  });
});
