import { alignRun } from "../src/providers/mlx";
import fs from "node:fs";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { applyScores, appendTokens, createLoom, getNode } from "../src/loom/dag";
import type { ScoredToken } from "../src/loom/types";
import { DemoProvider, demoTokenize } from "../src/providers/demo";
import { DEMO_PROMPT, sequences } from "../src/providers/demoCorpus";
import { ChunkAligner, choiceText, decodeVocabPiece, normalizeLogprobs, parseBytesLiteral } from "../src/providers/normalize";
import { OpenAICompatibleProvider, type ServerKind } from "../src/providers/openai";
import { RescoreUnsupportedError } from "../src/providers/types";

const fixture = (name: string) => fs.readFileSync(new URL(`./fixtures/${name}`, import.meta.url), "utf8");
const events = (name: string) => fixture(name).split("\n").filter((l) => l.startsWith("data: {")).map((l) => JSON.parse(l.slice(6)));
const signal = new AbortController().signal;
const collect = async (it: AsyncIterable<ScoredToken>) => {
  const out: ScoredToken[] = [];
  for await (const t of it) out.push(t);
  return out;
};

describe("normalizeLogprobs", () => {
  it("OpenAI legacy completions", () => {
    const out = normalizeLogprobs({
      logprobs: { tokens: ["The", " cat"], token_logprobs: [null, -1.5], top_logprobs: [null, { " cat": -1.5, " dog": -0.5 }], text_offset: [0, 3] },
    });
    expect(out[0]).toMatchObject({ text: "The", scored: false, topK: [] });
    expect(out[1].logprob).toBe(-1.5);
    expect(out[1].topK.map((c) => c.token)).toEqual([" dog", " cat"]);
    expect(out[1].topK[0].prob).toBeCloseTo(Math.exp(-0.5));
  });

  it("legacy byte literals", () => {
    expect(parseBytesLiteral("bytes:\\xf0\\x9f")).toEqual([0xf0, 0x9f]);
    expect(parseBytesLiteral("bytes: plain")).toBeUndefined();
    const out = normalizeLogprobs({ logprobs: { tokens: ["bytes:\\xc3", "bytes:\\xa9"], token_logprobs: [-1, -0.1], top_logprobs: [null, null] } });
    expect(new ChunkAligner().push("\u00e9", out).map((t) => t.text)).toEqual(["\u00e9"]);
  });

  it("chat format, as captured from llama-server", () => {
    const align = new ChunkAligner();
    const choices = events("llama-chat-stream.sse").map((e) => e.choices?.[0]).filter(Boolean);
    const out = choices.flatMap((c) => align.push(choiceText(c), normalizeLogprobs(c)));
    expect(out[0]).toMatchObject({ text: "Hello", tokenId: 9707 });
    expect(out[0].topK.map((c) => c.token)).toEqual(["Hello", "Hi", "Hey"]);
    expect(out.map((t) => t.text).join("")).toBe(choices.map(choiceText).join(""));
  });

  it("llama-server /v1/completions, as captured", () => {
    const out = events("llama-v1-stream.sse").flatMap((e) => normalizeLogprobs(e.choices[0]));
    expect(out.map((t) => t.text)).toEqual([" decides", " to"]);
    expect(out[0].logprob).toBeCloseTo(-3.6423, 3); // sampled token outside its own top-3
    expect(out[0].topK.map((c) => c.token)).toEqual([",", "'s", " is"]);
  });

  it("llama.cpp native completion_probabilities, new and old", () => {
    const out = events("llama-native-stream.sse").flatMap(normalizeLogprobs);
    expect(out).toHaveLength(5);
    expect(out[0]).toMatchObject({ text: "\u{1F991}", tokenId: 148823 });
    const old = normalizeLogprobs({ completion_probabilities: [{ content: " x", probs: [{ tok_str: " y", prob: 0.7 }, { tok_str: " x", prob: 0.2 }] }] });
    expect(old[0].logprob).toBeCloseTo(Math.log(0.2));
    const post = normalizeLogprobs({ completion_probabilities: [{ token: " x", prob: 0.9, top_probs: [{ token: " x", prob: 0.9 }] }] });
    expect(post[0].logprob).toBeCloseTo(Math.log(0.9));
    const missing = normalizeLogprobs({ completion_probabilities: [{ content: " z", probs: [{ tok_str: " y", prob: 0.7 }, { tok_str: " x", prob: 0.2 }] }] });
    expect(missing[0].logprobIsBound).toBe(true);
    expect(missing[0].logprob).toBeCloseTo(Math.log(0.1));
  });

  it("returns nothing for responses without logprobs", () => {
    for (const x of [null, {}, { logprobs: null }, { logprobs: { content: null } }, { text: "x" }]) expect(normalizeLogprobs(x)).toEqual([]);
  });

  it("decodes raw vocabulary pieces", () => {
    expect(decodeVocabPiece("\u0120lighthouse")).toBe(" lighthouse");
    expect(decodeVocabPiece("\u010a\u010a")).toBe("\n\n");
    expect(decodeVocabPiece("\u00c3\u00a9")).toBe("\u00e9");
    expect(decodeVocabPiece("\u2581the")).toBe(" the");
    expect(decodeVocabPiece("<|im_end|>")).toBe("<|im_end|>");
  });
});

describe("ChunkAligner", () => {
  const squid = [...new TextEncoder().encode("\u{1F991}")];
  const part = (b: number[], lp: number): ScoredToken => ({ text: "\uFFFD", bytes: b, logprob: lp, topK: [] });
  it("assembles bytes when every fragment is reported", () => {
    const a = new ChunkAligner();
    expect(a.push("", [part(squid.slice(0, 2), -1)])).toEqual([]);
    expect(a.push("\u{1F991}", [part(squid.slice(2), -0.5)])).toMatchObject([{ text: "\u{1F991}", logprob: -1.5 }]);
  });
  it("trusts the text when only the last fragment is reported", () => {
    const a = new ChunkAligner();
    expect(a.push(" \u{1F991}", [part([squid[3]], -0.5)])).toMatchObject([{ text: " \u{1F991}", logprob: -0.5 }]);
    expect(a.push("ok", [{ text: "ok", logprob: -1, topK: [] }])).toMatchObject([{ text: "ok", logprob: -1 }]);
  });
  it("passes unscored text through", () => {
    expect(new ChunkAligner().push("hey", [])).toMatchObject([{ text: "hey", scored: false }]);
  });
});

describe("server provider", () => {
  let handler: (req: { url: string; body: any }, res: http.ServerResponse) => void;
  let server: http.Server;
  let port = 0;
  const reply = (res: http.ServerResponse, body: unknown, status = 200) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(typeof body === "string" ? body : JSON.stringify(body));
  };
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let b = "";
      req.on("data", (c) => (b += c)).on("end", () => handler({ url: req.url!, body: b ? JSON.parse(b) : null }, res));
    });
    await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => void server.close());

  const make = (kind: ServerKind, mode: "completions" | "chat" = "completions") =>
    new OpenAICompatibleProvider({ kind, mode, baseUrl: `http://127.0.0.1:${port}/v1/`, model: "m", relay: false, chatInstruction: "Continue." });
  const gen = { maxTokens: 5, temperature: 1, topP: 1, topLogprobs: 10, signal };
  const score = { topLogprobs: 10, signal, known: [] };

  it("streams, and retries with 5 logprobs when a server caps them", async () => {
    const asked: number[] = [];
    handler = ({ body }, res) => {
      asked.push(body.logprobs);
      if (body.logprobs > 5) return reply(res, { error: { message: "logprobs must be at most 5" } }, 400);
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.end(fixture("llama-v1-stream.sse"));
    };
    expect((await collect(make("custom").generate("p", gen))).map((t) => t.text)).toEqual([" decides", " to"]);
    expect(asked).toEqual([10, 5]);
  });

  it("closes the connection when aborted mid-stream", async () => {
    const ctl = new AbortController();
    let closed!: () => void;
    const wasClosed = new Promise<void>((r) => (closed = r));
    handler = (_req, res) => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(fixture("llama-v1-stream.sse").split("\n\n")[0] + "\n\n");
      res.on("close", closed);
    };
    const run = async () => {
      for await (const _ of make("custom").generate("p", { ...gen, signal: ctl.signal })) ctl.abort();
    };
    await run().catch((e) => expect(e.name).toBe("AbortError"));
    await wasClosed;
  });

  it("echo rescoring: accepts a real echo", async () => {
    handler = ({ body }, res) => {
      expect(body).toMatchObject({ echo: true, max_tokens: 0 });
      reply(res, { choices: [{ logprobs: { tokens: ["The", " cat"], token_logprobs: [null, -2], top_logprobs: [null, { " cat": -2 }] } }] });
    };
    expect((await make("vllm").score("The cat", score)).map((t) => t.scored !== false)).toEqual([false, true]);
  });

  it("echo rescoring: refuses the token llama-server silently generates instead", async () => {
    handler = (_req, res) => reply(res, fixture("llama-echo-trap.json"));
    await expect(make("custom").score("The lighthouse keeper", score)).rejects.toThrow(RescoreUnsupportedError);
  });

  it("explains rejected echo and mlx without pretending a flag exists", async () => {
    handler = (_req, res) => reply(res, { error: { message: "Only no echo is supported" } }, 400);
    await expect(make("custom").score("x y", score)).rejects.toThrow(/Only no echo is supported/);
    await expect(make("mlx").score("x y", score)).rejects.toThrow(/no flag enables/);
    await expect(make("custom", "chat").score("x y", score)).rejects.toThrow(/Completions mode/);
  });

  it("llama-server: scores step by step, reuses known spans, and looks deeper for surprising tokens", async () => {
    const pieces = [{ id: 1, piece: "The" }, { id: 2, piece: " cat" }, { id: 3, piece: [32, 0xc3] }, { id: 4, piece: [0xa9] }];
    const calls: [number, number][] = [];
    handler = ({ url, body }, res) => {
      if (url === "/tokenize") return reply(res, { tokens: pieces });
      expect(url).toBe("/completion");
      calls.push([body.prompt.length, body.n_probs]);
      const target = pieces[body.prompt.length].id;
      const top = body.n_probs > 100 ? [{ id: 9, token: " z", logprob: -0.1 }, { id: target, token: "?", logprob: -7 }] : [{ id: 9, token: " z", logprob: -0.1 }];
      reply(res, { completion_probabilities: [{ id: 9, token: " z", logprob: -0.1, top_logprobs: top }] });
    };
    const l = createLoom("The");
    const known = getNode(appendTokens(l, l.rootId, [{ text: " cat", logprob: -0.3, topK: [] }]), l.rootId).spans;
    const out = await make("llama").score("The cat \u00e9", { ...score, known });
    expect(out.map((t) => t.text)).toEqual(["The", " cat", " \u00e9"]);
    expect(out[1].logprob).toBe(-0.3);
    expect(out[2].logprob).toBeCloseTo(-14);
    expect(calls.map((c) => c[0])).toEqual([2, 2, 3, 3]); // position 1 was never asked for
  });

  it("mlx: the captured response really does hide the sampled token", () => {
    const c = JSON.parse(fixture("mlx-nonstream.json")).choices[0];
    expect(c.text).toBe("uses artillery"); // leading space trimmed
    expect(c.logprobs.content.map((x: any) => decodeVocabPiece(x.token))).toEqual([",", " a"]); // neither was sampled
  });

  /** A small mlx_lm.server: scripted text, trimmed spaces, misleading ids, and the exact-match crash. */
  function fakeMlx(script: number[], vocab: Record<number, string>, listed: number[]) {
    const cache = new Set<string>();
    const log: string[] = [];
    const join = (ids: number[]) => ids.map((i) => vocab[i]).join("");
    const raw = (s: string) => s.replaceAll(" ", "\u0120");
    handler = ({ body }, res) => {
      const reply1 = (ids: number[], extra: object = {}) => reply(res, { choices: [{ text: join(ids).replace(/^ /, ""), finish_reason: "length", ...extra }] });
      expect(body.stream).toBe(false);
      expect(body.seed).toBeTypeOf("number"); // unseeded requests can hang the real server
      if (body.logit_bias) {
        log.push("spell");
        const id = Number(Object.keys(body.logit_bias)[0]);
        return reply1([id, id]);
      }
      if (cache.has(body.prompt)) {
        log.push("crash");
        return res.destroy();
      }
      for (const k of cache) if (body.prompt.startsWith(k)) cache.delete(k);
      if (body.prompt.endsWith(" a")) {
        log.push("evict");
        return reply1([]);
      }
      log.push(body.top_logprobs ? "list" : "exact");
      let at = 0;
      while (join(script.slice(0, at)) !== body.prompt.slice(2)) if (++at > script.length) throw new Error(`off script: ${body.prompt}`);
      const ids = script.slice(at, at + body.max_tokens);
      if (ids.length === body.max_tokens) cache.add(body.prompt + join(ids));
      const top = listed.map((id, i) => ({ id, token: raw(vocab[id]), logprob: -1 - ((i * 2) % 5) }));
      const content = ids.map((id) => (body.top_logprobs ? { ...top[0], top_logprobs: top } : { id, logprob: -id / 8 }));
      reply1(ids, { finish_reason: ids.length < body.max_tokens ? "stop" : "length", logprobs: { content } });
    };
    return { cache, log };
  }

  it("mlx: draws runs, restores trimmed spaces, keeps exact scores, never continues from an exact cache hit", async () => {
    const vocab = { 7: " is", 8: " was", 57: " uses", 50: "ful", 51: " ful", 13: "." };
    const script = [8, 57, 50, 51, 7, 8, 57, 50, 13, 7, 8, 13, 51, 7];
    const { log } = fakeMlx(script, vocab, [7, 8, 50, 51]);
    const out = await collect(make("mlx").generate("It", { ...gen, maxTokens: 99, seed: 1 }));
    expect(out.map((t) => t.tokenId)).toEqual(script);
    expect(out.map((t) => t.text).join("")).toBe(script.map((i) => vocab[i as 7]).join(""));
    expect(out[1]).toMatchObject({ text: " uses", logprob: -57 / 8 }); // not among the candidates, still exact
    expect(out[0].topK.map((c) => c.logprob)).toEqual([...out[0].topK.map((c) => c.logprob)].sort((a, b) => b - a));
    expect(log).not.toContain("crash");
    expect(log.filter((x) => x === "spell")).toHaveLength(2); // " uses" and ".", each learned once
  });

  it("mlx: stops at the token limit, and gets past an exact cache hit when forking lands on one", async () => {
    const vocab = { 7: " is", 8: " was" };
    const { cache, log } = fakeMlx([7, 8, 7, 8, 7, 8, 7, 8, 7, 8], vocab, [7, 8]);
    cache.add("It is");
    const out = await collect(make("mlx").generate("It is", { ...gen, maxTokens: 3, seed: 1 }));
    expect(out.map((t) => t.text)).toEqual([" was", " is", " was"]);
    expect(log.slice(0, 1)).toEqual(["crash"]);
    expect(log).toContain("evict");
  });

  it("mlx: cuts text into tokens, merging split characters", () => {
    const texts = (p: string[], t: string) => alignRun(p, t).map((x) => [x.text, x.count]);
    expect(texts([" a", " b"], "a b")).toEqual([[" a", 1], [" b", 1]]);
    expect(texts([" \uFFFD", "\uFFFD", " ok"], "\u{1F642} ok")).toEqual([[" \u{1F642}", 2], [" ok", 1]]);
    expect(texts(["hi", "\uFFFD"], "hi\uFFFD")).toEqual([["hi", 1], ["\uFFFD", 1]]);
    expect(texts(["hi", "<|end|>"], "hi")).toEqual([["hi", 1]]);
  });
});

describe("demo provider", () => {
  const demo = () => new DemoProvider(0);
  const opts = { maxTokens: 12, temperature: 0.8, topP: 1, topLogprobs: 10, signal };

  it("replays measured tokens on recorded prefixes and is deterministic", async () => {
    const a = await collect(demo().generate(DEMO_PROMPT, opts));
    expect(a.map((t) => t.text).join("")).toBe(sequences[0].tokens.slice(sequences[0].forkToken, sequences[0].forkToken + 12).map((t) => t.text).join(""));
    expect(await collect(demo().generate(DEMO_PROMPT, opts))).toEqual(a);
  });

  it("gives another recorded take when asked again at a fork", async () => {
    const s = sequences[1];
    const prefix = s.text.slice(0, s.starts[s.forkToken]);
    const p = demo();
    const first = await collect(p.generate(prefix, opts));
    const second = await collect(p.generate(prefix, opts));
    expect(second.map((t) => t.text)).not.toEqual(first.map((t) => t.text));
  });

  it("answers for text it has never seen, deterministically", async () => {
    const a = await collect(demo().generate("A quokka named Zed \u{1F991} walked to the", opts));
    expect(a).toHaveLength(12);
    expect(await collect(demo().generate("A quokka named Zed \u{1F991} walked to the", opts))).toEqual(a);
  });

  it("tokenizes losslessly and scores any text", async () => {
    for (const text of [DEMO_PROMPT, "caf\u00e9 \u{1F468}\u200D\u{1F469} \u4f60\u597d\n\n  x  42!", "She set down her zebra and waited."]) {
      expect(demoTokenize(text).map((p) => p.text).join("")).toBe(text);
      const l = createLoom(text);
      const scored = applyScores(l, l.rootId, await demo().score(text, { topLogprobs: 10, signal, known: [] }));
      expect(getNode(scored, l.rootId).scoredUntilOffset).toBe(text.length);
    }
  });

  it("returns the measured scores for unedited recorded text, and high surprise for an odd word", async () => {
    const out = await demo().score(DEMO_PROMPT, { topLogprobs: 10, signal, known: [] });
    expect(out.at(-1)!.logprob).toBe(sequences[0].tokens[out.length - 1].logprob);
    const odd = await demo().score(DEMO_PROMPT.replace("her cup", "her zebra"), { topLogprobs: 10, signal, known: [] });
    expect(odd.find((t) => /zebra/.test(t.text))!.logprob).toBeLessThan(-3);
  });

  it("stops when aborted", async () => {
    const ctl = new AbortController();
    let n = 0;
    for await (const _ of new DemoProvider(1).generate(DEMO_PROMPT, { ...opts, maxTokens: 100, signal: ctl.signal })) if (++n === 3) ctl.abort();
    expect(n).toBe(3);
  });
});
