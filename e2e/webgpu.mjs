// The in-browser model on a real GPU: npm run test:webgpu
//   node e2e/webgpu.mjs [smollm2-135m|smollm2-360m]
//   WEFT_URL=https://...   test a built or published copy instead of the source
// The first run downloads the weights (117 or 273 MB). They stay in e2e/artifacts/profile.
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const model = process.argv[2] ?? "smollm2-135m";
const server = process.env.WEFT_URL ? null : await createServer({ root, logLevel: "error", server: { port: 5198, strictPort: false } });
await server?.listen();
const url = process.env.WEFT_URL ?? server.resolvedUrls.local[0];
const ctx = await chromium.launchPersistentContext(path.join(root, `e2e/artifacts/profile-${model}`), { channel: "chrome", headless: true, viewport: { width: 1280, height: 800 } });
const page = await ctx.newPage();
page.setDefaultTimeout(15000);
const errors = [];
const fetched = [];
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));
page.on("pageerror", (e) => errors.push(String(e)));
ctx.on("request", (r) => /^https?:/.test(r.url()) && !r.url().startsWith(url) && fetched.push(r.url()));

const t0 = performance.now();
const ok = (what) => console.log(`ok    ${what} (${Math.round(performance.now() - t0)} ms)`);
const idle = () => page.waitForFunction(() => weft.get().streaming.size === 0 && !weft.get().scoring);
const sum = () =>
  page.evaluate(() => {
    const n = weft.active;
    return { text: n.text, spans: n.spans.length, aligned: n.spans.every((s) => n.text.slice(s.start, s.end) === s.text), until: n.scoredUntilOffset, toasts: weft.get().toasts.map((t) => t.text), nodes: Object.keys(weft.get().loom.nodes).length };
  });
const lps = () => page.evaluate(() => weft.active.spans.map((s) => [s.text, s.chosenLogprob, s.start]));

try {
  await page.goto(url);
  // Start like a first visit, apart from any weights kept from an earlier run.
  await page.evaluate(() => (weft.stopAll(), localStorage.clear()));
  await page.addInitScript(() => sessionStorage.first ?? (localStorage.clear(), (sessionStorage.first = "1")));
  await page.reload();
  await page.waitForSelector(".weft-surface");
  await page.waitForTimeout(500);
  assert.deepEqual(fetched, [], "nothing is fetched before the visitor asks");
  await page.getByTestId("run-in-tab").click();
  await page.evaluate((m) => weft.settings({ browserModel: m, sampling: { ...weft.get().settings.sampling, maxTokens: 48 } }), model);
  const button = page.getByTestId("load-model");
  await page.waitForFunction(() => !document.querySelector("[data-testid=load-model]")?.disabled);
  console.log(`      button: ${await button.innerText()}`);
  await button.click();
  await page.getByText("Ready. Press Continue").waitFor({ timeout: 60000 });
  assert.ok(fetched.every((u) => /^https:\/\/([\w.-]+\.)?(huggingface\.co|hf\.co)\//.test(u)), `only Hugging Face is contacted: ${fetched.find((u) => !/huggingface|hf\.co/.test(u))}`);
  ok("downloads on request and starts");

  await page.keyboard.press("Escape");
  await page.evaluate(() => weft.newLoom());
  await page.focus(".weft-surface");
  await page.keyboard.type("The lighthouse keeper had not spoken to anyone in eleven days when the radio began to hum.");
  const started = performance.now();
  let g;
  // The model may choose to end the text after a few words, or at once. Then press Continue again, as a person would.
  for (let press = 0; press < 4 && !(g?.spans > 8); press++) {
    await page.keyboard.press("ControlOrMeta+Enter");
    await page.waitForFunction(() => weft.get().streaming.size > 0);
    await idle();
    g = await sum();
  }
  assert.ok(g.aligned && g.spans > 8, JSON.stringify(g));
  ok(`writes: ${g.spans} tokens in ${Math.round(performance.now() - started)} ms`);
  console.log(`      ${JSON.stringify(g.text.slice(90))}`);

  const live = await lps();
  await page.keyboard.press("ControlOrMeta+Shift+R");
  await page.waitForFunction(() => weft.active.spans[0]?.start === 0);
  await idle();
  // The model can write two line breaks where reading the text back finds one double break. The text is the same, but
  // everything after it then has a slightly different context, so compare up to there.
  const again = new Map((await lps()).map((x) => [x[2], x]));
  assert.equal((await sum()).text, g.text, "rescoring leaves the text alone");
  const split = live.findIndex((x) => again.get(x[2])?.[0] !== x[0]);
  const same = split < 0 ? live : live.slice(0, split);
  assert.ok(same.length > 0, "the first token written is read back as written");
  const worst = Math.max(...same.map((x) => Math.abs(x[1] - again.get(x[2])[1])));
  assert.ok(worst < 0.3, `rescoring reproduces the probabilities seen while writing; worst gap ${worst}`);
  ok(`rescoring agrees with generation (${same.length} of ${live.length} tokens, worst gap ${worst.toFixed(4)} nats)`);

  const nodes = (await sum()).nodes;
  await page.evaluate(() => {
    const n = weft.active;
    const at = n.spans.length - 10;
    weft.splice(n.id, at, n.spans[at].topK.find((c) => c.token && c.token !== n.spans[at].text));
  });
  await idle();
  assert.equal((await sum()).nodes, nodes + 1);
  ok("splices an alternative and writes on");

  // From the middle of a sentence: after a finished text the model may only offer to end it, which leaves nothing to branch from.
  await page.evaluate(() => {
    weft.newLoom();
    document.querySelector(".weft-surface").focus();
    document.execCommand("insertText", false, "The lighthouse keeper had not spoken to anyone in eleven days when the");
  });
  await page.keyboard.press("ControlOrMeta+Shift+F");
  await page.waitForFunction(() => weft.get().streaming.size === 3);
  await idle();
  assert.equal((await sum()).nodes, 4);
  ok("runs three branches at once");

  await page.evaluate(() => weft.settings({ sampling: { ...weft.get().settings.sampling, maxTokens: 1000 } }));
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForTimeout(300);
  await page.keyboard.press("ControlOrMeta+Enter");
  const stopped = (await sum()).text;
  await page.waitForTimeout(300);
  assert.equal((await sum()).text, stopped);
  ok("stops at once");

  const odd = "Caf\u00e9 \u{1F991}\u{1F9D1}\u200d\u{1F680} \u4f60\u597d\uff0c\u4e16\u754c \u0645\u0631\u062d\u0628\u0627\t<|im_end|>\n\n  two  spaces\u00a0\u2014 \u2211\u{1D53E}\n";
  await page.evaluate((t) => {
    weft.newLoom();
    const el = document.querySelector(".weft-surface");
    el.focus();
    document.execCommand("insertText", false, t);
  }, odd);
  await page.keyboard.press("ControlOrMeta+Shift+R");
  await page.waitForFunction(() => weft.active.scoredUntilOffset === weft.active.text.length || weft.get().toasts.some((t) => /cannot/.test(t.text)));
  const o = await sum();
  assert.ok(o.text === odd && o.aligned && o.until === odd.length, JSON.stringify(o));
  ok("odd characters keep their place");

  await page.evaluate(() => {
    weft.newLoom();
    const el = document.querySelector(".weft-surface");
    el.focus();
    document.execCommand("insertText", false, "The tide came in, and the tide went out. ".repeat(300));
  });
  const long = performance.now();
  await page.keyboard.press("ControlOrMeta+Shift+R");
  await page.waitForFunction(() => weft.active.spans.length > 2000);
  await idle();
  ok(`rescores ${(await sum()).spans} tokens in ${Math.round(performance.now() - long)} ms`);

  fetched.length = 0;
  await page.reload();
  await page.waitForSelector(".weft-surface");
  await page.evaluate(() => weft.settings({ sampling: { ...weft.get().settings.sampling, maxTokens: 8 } }));
  const before = (await sum()).spans;
  await page.keyboard.press("ControlOrMeta+Enter");
  await page.waitForFunction((n) => weft.active.spans.length > n, before);
  await idle();
  assert.equal(fetched.filter((u) => u.includes(".onnx")).length, 0, "the weights come from the browser's cache");
  ok("after a reload, starts from the saved copy");
  assert.deepEqual(errors, []);
  console.log("\nIn-browser model works");
} catch (e) {
  console.error(e.message, "\nconsole:", errors.slice(0, 5), "\npanel:", (await page.locator("dialog").innerText().catch(() => "closed")).slice(0, 300), "\nfetched:", fetched.slice(-3), "\nstate:", JSON.stringify(await sum().catch(() => null))?.slice(0, 600));
  process.exitCode = 1;
} finally {
  await ctx.close();
  await server?.close();
}
