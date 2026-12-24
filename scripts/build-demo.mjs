// Records the Demo Loom corpus from a real model served by llama-server.
//   llama-server -m qwen2.5-1.5b-instruct-q8_0.gguf --port 8092 -c 4096
//   node scripts/build-demo.mjs http://127.0.0.1:8092
// Everything in src/loom/demo-corpus.json is measured output, not made-up numbers.
import fs from "node:fs";

const base = process.argv[2] ?? "http://127.0.0.1:8092";
const PROMPT =
  "The lighthouse keeper had not spoken to anyone in eleven days when the radio began to hum. It was not a voice, exactly. It was lower than a voice, and more patient, and it seemed to be coming from somewhere beneath the water.\n\nShe set down her cup and";
const SAMPLING = { temperature: 0.75, top_p: 0.95, min_p: 0.05 };
const K = 10;

const post = async (path, body) => {
  const r = await fetch(base + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return r.json();
};
const pool = async (items, fn, n = 4) => {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => { while (i < items.length) { const k = i++; out[k] = await fn(items[k], k); } }));
  return out;
};

const vocab = new Map(); // token id -> index
const words = [];
const ids = [];
const v = (t) => {
  if (!vocab.has(t.id)) { vocab.set(t.id, words.length); words.push(t.token); ids.push(t.id); }
  return vocab.get(t.id);
};
const lp = (x) => Math.round(x * 1000);
const pack = (p) => [v(p), lp(p.logprob), p.top_logprobs.flatMap((c) => [v(c), lp(c.logprob)])];
const entropy = (p) => p.top_logprobs.reduce((h, c) => h - Math.exp(c.logprob) * c.logprob, 0);

const gen = async (prompt, n, seed) =>
  (await post("/completion", { prompt, n_predict: n, n_probs: K, seed, cache_prompt: true, ignore_eos: true, ...SAMPLING })).completion_probabilities;

// Teacher-force the human-written prompt, one position at a time.
const promptIds = (await post("/tokenize", { content: PROMPT, with_pieces: true })).tokens;
const promptProbs = [];
for (let i = 1; i < promptIds.length; i++) {
  const r = await post("/completion", { prompt: promptIds.slice(0, i).map((t) => t.id), n_predict: 1, n_probs: 3000, cache_prompt: true, temperature: 0 });
  const top = r.completion_probabilities[0].top_logprobs;
  const hit = top.find((c) => c.id === promptIds[i].id);
  promptProbs.push({ id: promptIds[i].id, token: promptIds[i].piece, logprob: hit ? hit.logprob : top.at(-1).logprob, top_logprobs: top.slice(0, K) });
}

const pre = promptIds.map((t) => t.id);
// Seed 130 from the string prompt gave the trunk we liked; keep it reproducible.
const trunk = await gen(PROMPT, 260, 130);
const seqs = [{ from: null, toks: trunk.map(pack) }];

const pick = (toks, count, limit) =>
  toks.map((t, i) => ({ i, h: entropy(t) })).slice(0, limit).filter((x) => x.h > 1).sort((a, b) => b.h - a.h).slice(0, count);

const jobs = pick(trunk, 10, 95).flatMap(({ i }) =>
  trunk[i].top_logprobs.filter((c) => c.id !== trunk[i].id).slice(0, 4).map((alt, rank) => ({ seq: 0, i, alt, rank, ids: [...pre, ...trunk.slice(0, i).map((t) => t.id)], top: trunk[i].top_logprobs })));
const run = (list, len) => pool(list, async (j, k) => {
  const rest = await gen([...j.ids, j.alt.id], len, 500 + k);
  return { ...j, toks: [{ ...j.alt, top_logprobs: j.top }, ...rest] };
});
const first = await run(jobs, 48);
for (const f of first) { f.index = seqs.length; seqs.push({ from: [0, f.i], toks: f.toks.map(pack) }); }

// Second level, so the demo tree has depth.
const deeper = first.filter((f) => f.rank === 0).slice(0, 4).flatMap((f) =>
  pick(f.toks.slice(1), 1, 24).flatMap(({ i }) => {
    const at = i + 1;
    return f.toks[at].top_logprobs.filter((c) => c.id !== f.toks[at].id).slice(0, 2).map((alt) => ({ parent: f.index, i: at, alt, ids: [...f.ids, ...f.toks.slice(0, at).map((t) => t.id)], top: f.toks[at].top_logprobs }));
  }));
for (const d of await run(deeper, 40)) seqs.push({ from: [d.parent, d.i], toks: d.toks.map(pack) });

const out = {
  model: "Qwen2.5-1.5B-Instruct (Q8_0), recorded",
  prompt: PROMPT,
  promptToks: [[v({ id: promptIds[0].id, token: promptIds[0].piece }), null, []], ...promptProbs.map(pack)],
  seqs,
  vocab: words,
  ids,
};
const dest = new URL("../src/loom/demo-corpus.json", import.meta.url);
fs.writeFileSync(dest, JSON.stringify(out));
console.log(`${seqs.length} sequences, ${seqs.reduce((n, s) => n + s.toks.length, 0)} tokens, ${words.length} vocab, ${(fs.statSync(dest).size / 1024).toFixed(0)} KB`);
console.log(trunk.map((t) => t.token).join(""));
