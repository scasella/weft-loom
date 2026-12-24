import { describe, expect, it } from "vitest";
import { applyScores, appendTokens, createLoom, getNode } from "../src/loom/dag";
import { normalizeOffsets, TokenNewlines } from "../src/loom/newlines";
import { assertAligned, commonPrefixLength, diffText, editRanges, findSpanIndex, invalidateFrom, partingWord, spanAtCaret } from "../src/loom/spans";
import { assembleAll, incompleteTailLength } from "../src/loom/utf8";
import { tok, toks } from "./helpers";

const nodeOf = (...texts: string[]) => {
  const l = createLoom("");
  const next = appendTokens(l, l.rootId, toks(...texts));
  return getNode(next, l.rootId);
};

describe("UTF-16 alignment", () => {
  it.each([
    ["ASCII with leading spaces", ["Hello", " world", ",", " again"]],
    ["CJK", ["\u4f60\u597d", "\uff0c", "\u4e16\u754c", " ok"]],
    ["surrogate pairs and ZWJ emoji", ["Hi ", "\u{1F991}", " \u{1F468}\u200D\u{1F469}\u200D\u{1F467}", "\u{1F1EF}\u{1F1F5}", "!"]],
    ["LF newlines", ["a", "\n", "\n\n", "b"]],
  ])("%s", (_name, texts) => {
    const n = nodeOf(...texts);
    expect(n.text).toBe(texts.join(""));
    assertAligned(n.text, n.spans, n.scoredUntilOffset);
    for (const s of n.spans) for (let o = s.start; o < s.end; o++) expect(findSpanIndex(n.spans, o)).toBe(s.index);
  });

  it("stores CRLF and lone CR as LF so offsets match what a textarea reports", () => {
    const n = nodeOf("a\r\n", "b\r", "\nc", "\r", "d");
    expect(n.text).toBe("a\nb\nc\nd");
    assertAligned(n.text, n.spans, n.scoredUntilOffset);
  });

  it("maps offsets through CRLF conversion", () => {
    const { text, map } = normalizeOffsets("a\r\nb\r\nc");
    expect(text).toBe("a\nb\nc");
    expect([0, 1, 3, 4, 6, 7].map(map)).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it("converts CR and LF split over two tokens to one newline", () => {
    const c = new TokenNewlines();
    expect(["x\r", "\n", "\r", "y"].map((t) => c.convert(t))).toEqual(["x\n", "", "\n", "y"]);
  });

  it("detects a misaligned span", () => {
    const n = nodeOf("ab", "cd");
    expect(() => assertAligned("abXd", n.spans)).toThrow(/span 1/);
  });
});

describe("lookup", () => {
  const n = nodeOf("The", " cat", " sat");
  it("returns -1 outside spans", () => {
    expect(findSpanIndex(n.spans, -1)).toBe(-1);
    expect(findSpanIndex(n.spans, 11)).toBe(-1);
    expect(findSpanIndex([], 0)).toBe(-1);
  });
  it("uses the preceding token at the end of the text", () => {
    expect(spanAtCaret(n.spans, 11)?.text).toBe(" sat");
    expect(spanAtCaret(n.spans, 3)?.text).toBe(" cat");
  });
});

describe("edits", () => {
  it("never splits a surrogate pair", () => {
    // Same high surrogate, different low surrogate.
    expect(commonPrefixLength("a\u{1F600}", "a\u{1F601}")).toBe(1);
    // Different high surrogate, same low surrogate.
    const d = diffText("a\u{1F600}b", "a\u{1FA00}b");
    expect(d).toEqual({ start: 1, oldEnd: 3, newEnd: 3 });
  });

  it("finds insertions, deletions and replacements", () => {
    expect(diffText("abcd", "abXcd")).toEqual({ start: 2, oldEnd: 2, newEnd: 3 });
    expect(diffText("abcd", "ad")).toEqual({ start: 1, oldEnd: 3, newEnd: 1 });
    expect(diffText("aaa", "aaaa")).toEqual({ start: 3, oldEnd: 3, newEnd: 4 });
    expect(commonPrefixLength("x".repeat(5000) + "a", "x".repeat(5000) + "b")).toBe(5000);
  });

  it("keeps spans ending at the edit, and drops the straddling one and all after it", () => {
    const n = nodeOf("The", " cat", " sat", " down");
    expect(invalidateFrom(n.spans, 7).map((s) => s.text)).toEqual(["The", " cat"]); // exactly on a boundary
    expect(invalidateFrom(n.spans, 9).map((s) => s.text)).toEqual(["The", " cat"]); // inside " sat"
    expect(invalidateFrom(n.spans, 0)).toEqual([]);
    expect(invalidateFrom(n.spans, 99)).toBe(n.spans);
  });

  it("carries human ranges through edits", () => {
    const at = (r: { start: number; end: number }[], b: string, a: string) => editRanges(r, diffText(b, a));
    expect(at([], "model text", "model new text")).toEqual([{ start: 6, end: 10 }]);
    // Insertion before an existing range shifts it.
    expect(at([{ start: 6, end: 10 }], "model text", "a model text")).toEqual([{ start: 0, end: 2 }, { start: 8, end: 12 }]);
    // Deletion adds nothing.
    expect(at([], "model text", "model")).toEqual([]);
    // Insertion inside model text splits nothing that is human.
    expect(at([{ start: 0, end: 5 }], "human model", "huXman model")).toEqual([{ start: 0, end: 6 }]);
  });
});

describe("partial UTF-8 tokens", () => {
  const squid = [...new TextEncoder().encode("\u{1F991}")];
  const part = (bytes: number[], logprob: number) => ({ text: "\uFFFD", bytes, logprob, topK: [] });

  it("merges a character split over tokens into one span", () => {
    const out = assembleAll([tok("Hi"), part([32, ...squid.slice(0, 2)], -1), part([squid[2]], -0.25), part([squid[3]], -0.5), tok("!")]);
    expect(out.map((t) => t.text)).toEqual(["Hi", " \u{1F991}", "!"]);
    expect(out[1].logprob).toBeCloseTo(-1.75);
    expect(nodeText(out)).toBe("Hi \u{1F991}!");
  });

  it("knows how many bytes are pending", () => {
    expect(incompleteTailLength([0x61])).toBe(0);
    expect(incompleteTailLength([0xf0, 0x9f])).toBe(2);
    expect(incompleteTailLength([0xe2, 0x80, 0x94])).toBe(0);
    expect(incompleteTailLength([0x61, 0xc3])).toBe(1);
  });

  it("flushes a character that never completes as U+FFFD", () => {
    expect(assembleAll([part(squid.slice(0, 3), -1)]).map((t) => t.text)).toEqual(["\uFFFD"]);
  });

  function nodeText(tokens: ReturnType<typeof assembleAll>) {
    const l = createLoom("");
    const n = getNode(appendTokens(l, l.rootId, tokens), l.rootId);
    assertAligned(n.text, n.spans, n.scoredUntilOffset);
    return n.text;
  }
});

describe("applyScores", () => {
  it("rejects scores that do not spell the text", () => {
    const l = createLoom("abc");
    expect(() => applyScores(l, l.rootId, toks("ab", "X"))).toThrow(/line up/);
    expect(() => applyScores(l, l.rootId, toks("ab"))).toThrow(/cover 2 of 3/);
  });
});

describe("where two branches part", () => {
  it("is the start of the first word that differs, not a letter inside it", () => {
    expect(partingWord("the old house", "the olive tree")).toBe(4);
    expect(partingWord("the old house", "the new house")).toBe(4);
    expect(partingWord("it wasn't", "it wasn\u2019t")).toBe(3);
  });
  it("counts a word that goes on as changed, and one that is only followed by something else as shared", () => {
    expect(partingWord("a light", "a lighthouse")).toBe(2);
    expect(partingWord("a light.", "a light, then")).toBe(7);
    expect(partingWord("a light", "a light and more")).toBe(7);
  });
  it("copes with nothing shared, nothing different, and scripts without spaces", () => {
    expect(partingWord("yes", "no")).toBe(0);
    expect(partingWord("same", "same")).toBe(4);
    const long = "\u4f60".repeat(60);
    expect(partingWord(long + "\u597d", long + "\u4e16")).toBe(60);
  });
});
