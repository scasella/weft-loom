// End-to-end checks in a real Chrome: npm run test:browser
// Functional scenarios run in parallel, each in its own profile. The performance
// scenario runs alone afterwards, so nothing competes with it.
//   node e2e/run.mjs [filter]     run matching scenarios
//   WEFT_URL=https://...          test a built or published copy instead of the source
//   WEFT_CHROME=/path/to/chrome   use a specific browser
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.join(root, "e2e/artifacts");
fs.mkdirSync(out, { recursive: true });

const server = process.env.WEFT_URL ? null : await createServer({ root, logLevel: "error", server: { port: 5199, strictPort: false } });
await server?.listen();
const URL_ = process.env.WEFT_URL ?? server.resolvedUrls.local[0];
const browser = await chromium.launch(process.env.WEFT_CHROME ? { executablePath: process.env.WEFT_CHROME } : { channel: "chrome" });

const mod = process.platform === "darwin" ? "Meta" : "Control";

async function open(opts = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, acceptDownloads: true, ...opts.context });
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  page.errors = [];
  page.on("console", (m) => m.type() === "error" && page.errors.push(m.text()));
  page.on("pageerror", (e) => page.errors.push(String(e)));
  if (opts.init) await page.addInitScript(opts.init);
  await page.goto(opts.url ?? URL_);
  await page.waitForSelector(opts.wait ?? ".weft-surface, .weft-surface-cm");
  // Short continuations: the scenarios check behaviour, not length.
  if (!opts.url) await page.evaluate(() => window.weft.settings({ sampling: { ...window.weft.get().settings.sampling, maxTokens: 40 } }));
  return page;
}
const state = (p) =>
  p.evaluate(() => {
    const s = window.weft.get();
    const n = s.loom.nodes[s.loom.activeId];
    return { active: n.id, text: n.text, spans: n.spans.length, until: n.scoredUntilOffset, dirty: !!n.meta.dirty, nodes: Object.keys(s.loom.nodes).length, root: s.loom.rootId, streaming: s.streaming.size, inspector: s.inspector, caret: s.caret };
  });
const surfaceText = (p) => p.evaluate(() => window.weft.surface.getValue());
const layers = (p) => p.evaluate(() => Object.fromEntries([...CSS.highlights].map(([k, h]) => [k, [...h].map((r) => [r.startOffset, r.endOffset]).sort((a, b) => a[0] - b[0])])));
const idle = (p) => p.waitForFunction(() => window.weft.get().streaming.size === 0, null, { timeout: 20000 });
const token = (p, text) => p.evaluate((t) => window.weft.active.spans.find((s) => s.text === t), text);
const rectOf = (p, s) => p.evaluate(({ start, end }) => window.weft.surface.getRectForRange(start, end).toJSON(), s);

/** Coloured pixels in the text column: proof that something was actually painted. */
async function colour(p) {
  await p.waitForTimeout(320); // a new lens takes 220 ms
  const png = await p.screenshot({ clip: { x: 100, y: 120, width: 800, height: 420 } });
  return p.evaluate(async (b64) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
    c.drawImage(bmp, 0, 0);
    const d = c.getImageData(0, 0, bmp.width, bmp.height).data;
    let warm = 0, cool = 0;
    for (let i = 0; i < d.length; i += 4) {
      if (d[i] - d[i + 2] > 14) warm++;
      else if (d[i + 2] - d[i] > 14) cool++;
    }
    return { warm, cool };
  }, png.toString("base64"));
}

/** How light the page is at some points, 0 to 255 */
async function light(p, points) {
  const png = await p.screenshot();
  return p.evaluate(async ([b64, points]) => {
    const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
    const c = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
    c.drawImage(bmp, 0, 0);
    const k = bmp.width / innerWidth;
    return points.map(([x, y]) => { const d = c.getImageData(Math.round(x * k), Math.round(y * k), 1, 1).data; return Math.round((d[0] + d[1] + d[2]) / 3); });
  }, [png.toString("base64"), points]);
}
/** A picture of a part of the page once it has stopped changing: the status line fills in late on a busy machine. */
async function still(p, clip) {
  for (let last = await p.screenshot({ clip }), i = 0; ; i++) {
    await p.waitForTimeout(250);
    const now = await p.screenshot({ clip });
    if (now.equals(last) || i > 12) return now;
    last = now;
  }
}
/** Lightness of the tiles of visible, surprising words, just above their letters, and of the bare page beside the text. */
async function tiles(p) {
  const at = await p.evaluate(() => {
    const b = document.querySelector("[data-canvas]").getBoundingClientRect();
    const em = parseFloat(getComputedStyle(document.querySelector(".cm-scroller, textarea.weft-surface")).fontSize);
    const found = [];
    for (const s of window.weft.active.spans) {
      if (s.chosenLogprob > -3 || s.text.trim().length < 3) continue;
      const r = window.weft.surface.getRectForRange(s.start, s.end);
      // Along the lower edge of the tile, under the letters. Five places, as a neighbour's shadow may fall on some.
      if (r && r.top > b.top + 30 && r.bottom < b.bottom - 40) for (let k = 0; k < 5; k++) found.push([r.right - 4 - (k * (Math.min(r.width, 60) - 8)) / 4, r.top + r.height / 2 + em * 0.72]);
    }
    return { found, page: [b.left + 5, b.bottom - 50] };
  });
  const [page, ...points] = await light(p, [at.page, ...at.found]);
  const raised = [];
  for (let i = 0; i < points.length; i += 5) raised.push(points.slice(i, i + 5).sort((a, b) => a - b)[2]);
  return { page, raised };
}
const NO_WEBGL = () => {
  const real = HTMLCanvasElement.prototype.getContext;
  HTMLCanvasElement.prototype.getContext = function (type, ...rest) { return type === "webgl2" ? null : real.call(this, type, ...rest); };
};

/** Keeps every picture of the tiles as it goes to the graphics card: where they are, how high, and in what colour. */
const WATCH_TILES = () => {
  let shown = [];
  // The time of the frame, which motion goes by. The picture itself is ready a little later, on a busy machine a lot.
  let frame = 0;
  const { requestAnimationFrame } = window;
  window.requestAnimationFrame = (f) => requestAnimationFrame((t) => { frame = t; f(t); });
  const { bufferData } = WebGL2RenderingContext.prototype;
  WebGL2RenderingContext.prototype.bufferData = function (target, data, usage) {
    if (usage === this.DYNAMIC_DRAW && data instanceof Float32Array) {
      const top = new DOMMatrix(getComputedStyle(document.querySelector(".weft-relief canvas")).transform).m42;
      const tiles = [];
      const r = (v) => Math.round(v * 100) / 100;
      for (let i = 0; i < data.length; i += 12) tiles.push({ x: r(data[i]), y: r(data[i + 1] + top), w: r(data[i + 2]), z: r(data[i + 4]), colour: [...data.slice(i + 8, i + 11)].map(r).join() });
      shown.push({ t: frame, tiles });
    }
    return bufferData.apply(this, arguments);
  };
  window.__rest = () => shown.at(-1).tiles.map((t) => JSON.stringify(t)).sort();
  /** Does something, and gives the pictures of it, in ms since the first one, and how many still came in the last 150 ms */
  window.__film = async (what, ms) => {
    const before = shown.at(-1)?.tiles ?? [];
    shown = shown.slice(-1);
    new Function(what)();
    await new Promise((k) => setTimeout(k, ms));
    const frames = shown.slice(1);
    const end = performance.now();
    return { before, late: frames.filter((f) => f.t > end - 150).length, frames: frames.map((f) => ({ t: Math.round(f.t - frames[0].t), tiles: f.tiles })) };
  };
};
const WATCH_TILES_CM = `delete HTMLTextAreaElement.prototype.createValueRange; (${WATCH_TILES})()`;

/** The centre of every visible token must map back to that token. */
const roundTrip = (p) =>
  p.evaluate(() => {
    const { surface, active } = window.weft;
    const box = document.querySelector("[data-canvas]").getBoundingClientRect();
    let checked = 0;
    const wrong = [];
    for (const s of active.spans) {
      if (!s.text.trim()) continue;
      const r = surface.getRectForRange(s.start, s.end);
      if (!r || r.top < box.top || r.bottom > box.bottom - 80) continue;
      const at = surface.getOffsetFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      checked++;
      if (at === null || at < s.start || at >= s.end) wrong.push([s.text, s.start, at]);
    }
    return { checked, wrong };
  });

const noOpaqueRange = () => delete HTMLTextAreaElement.prototype.createValueRange;

const scenarios = {
  async "loads the demo with no errors and a pristine textarea"() {
    const p = await open();
    const s = await state(p);
    assert.equal(s.nodes, 7);
    assert.ok(s.spans > 100);
    assert.equal(await surfaceText(p), s.text);
    const dom = await p.evaluate(() => {
      const t = document.querySelector("textarea.weft-surface");
      return { children: t.childNodes.length, value: t.value, clone: document.querySelectorAll("body > div[aria-hidden]").length };
    });
    assert.deepEqual(dom, { children: 0, value: s.text, clone: 0 });
    assert.equal(await p.locator("[data-node]").count(), 7);
    await p.screenshot({ path: path.join(out, "demo.png") });
    return p;
  },

  async "lenses paint, switch without touching ranges or the DOM, and clean mode clears"() {
    const p = await open();
    const before = await layers(p);
    await p.evaluate(() => {
      window.objects = [...CSS.highlights.values()];
      window.mutations = 0;
      new MutationObserver((m) => (window.mutations += m.length)).observe(document.querySelector("[data-canvas]"), { subtree: true, childList: true, attributes: true, characterData: true });
    });
    // Count mutations first: Playwright itself touches the page when it takes screenshots.
    for (const k of ["Alt+Digit2", "Alt+Digit3", `${mod}+Period`, "Alt+Digit1"]) await p.keyboard.press(k);
    assert.equal(await p.evaluate(() => window.mutations), 0);
    const surprise = await colour(p);
    await p.keyboard.press("Alt+Digit2");
    const fork = await colour(p);
    await p.keyboard.press("Alt+Digit3");
    const prov = await colour(p);
    await p.screenshot({ path: path.join(out, "provenance.png") });
    await p.keyboard.press(`${mod}+Period`);
    const clean = await colour(p);
    await p.keyboard.press(`${mod}+Period`);
    assert.equal(await p.evaluate(() => document.documentElement.dataset.lens), "provenance");
    assert.ok(surprise.warm > 8000 && surprise.cool < 500, JSON.stringify(surprise));
    assert.ok(fork.cool > 1000 && fork.warm < 500, JSON.stringify(fork));
    assert.ok(prov.warm > 1000 && prov.cool > 2000, JSON.stringify(prov));
    assert.ok(clean.warm + clean.cool < 200, JSON.stringify(clean));
    assert.deepEqual(await layers(p), before);
    assert.equal(await p.evaluate(() => [...CSS.highlights.values()].every((h, i) => h === window.objects[i])), true);
    return p;
  },

  async "fork thresholds re-bucket live"() {
    const p = await open();
    await p.click('[data-lens-button="fork"]');
    const count = async () => Number((await p.textContent('[data-testid="fork-count"]')).split(" ")[0]);
    const a = await count();
    await p.locator('input[aria-label="Entropy above"]').fill("0.8");
    const b = await count();
    const l = await layers(p);
    assert.ok(b > a && a > 0, `${a} -> ${b}`);
    assert.equal(l["weft-fork"].length + l["weft-fork-strong"].length, b);
    await p.screenshot({ path: path.join(out, "forks.png") });
    return p;
  },

  async "inspect, splice, and scrub between siblings"() {
    const p = await open();
    const s0 = await state(p);
    await p.keyboard.press("Alt+KeyI");
    const t = await token(p, " about");
    const r = await rectOf(p, t);
    await p.mouse.click(r.x + r.width / 2, r.y + r.height / 2);
    const pop = p.locator("[data-inspector]");
    await pop.waitFor();
    const box = await pop.boundingBox();
    assert.ok(Math.abs(box.y - (r.y + r.height + 6)) < 2 || Math.abs(box.y + box.height + 6 - r.y) < 2, "popover is anchored to the token");
    assert.match(await pop.innerText(), /\u00b7about/);
    assert.equal(await pop.locator("[data-alt]").count(), 10);
    await p.screenshot({ path: path.join(out, "inspector.png") });
    const alt = pop.locator('[data-alt="other"]').first();
    await alt.click();
    await p.waitForFunction((n) => window.weft.active.spans.length > n + 5, t.index);
    const s1 = await state(p);
    assert.equal(s1.nodes, s0.nodes + 1);
    assert.equal(await p.locator("[data-node]").count(), s0.nodes + 1);
    assert.equal(s1.text.slice(0, t.start), s0.text.slice(0, t.start));
    assert.equal(await p.evaluate((i) => window.weft.active.spans[i].source, t.index), "human-spliced");
    assert.equal(await p.evaluate((id) => window.weft.get().loom.nodes[id].text, s0.root), s0.text);
    await idle(p);
    const spliced = (await state(p)).text;
    assert.match(await p.textContent('[data-testid="sibling-pill"]'), /Branch 4 \/ 4/);
    await p.keyboard.press(`${mod}+BracketRight`); // wraps to the original
    assert.equal(await surfaceText(p), s0.text);
    assert.match(await p.textContent('[data-testid="sibling-pill"]'), /Branch 1 \/ 4/);
    await p.keyboard.press(`${mod}+BracketLeft`);
    assert.equal(await surfaceText(p), spliced);
    // The highlights follow the text, not the previous branch.
    const l = await layers(p);
    assert.deepEqual(l["weft-prov-splice"], [[t.start, (await state(p)).text.indexOf(await p.evaluate((i) => window.weft.active.spans[i].text, t.index), t.start) + (await p.evaluate((i) => window.weft.active.spans[i].text.length, t.index))]]);
    return p;
  },

  async "auto-pause stops at a fork, then accepts, then takes an alternative"() {
    const p = await open();
    await p.keyboard.press("Alt+KeyP");
    await p.focus(".weft-surface");
    await p.keyboard.press(`${mod}+Enter`);
    await p.waitForSelector('[data-inspector][data-mode="paused"]', { timeout: 15000 });
    const s = await state(p);
    assert.equal(s.streaming, 0);
    assert.equal(s.inspector.spanIndex, s.spans - 1);
    assert.ok(await p.evaluate(() => window.weft.inspectedSpan().entropy > window.weft.get().settings.autoPause.entropy));
    await p.waitForTimeout(200);
    assert.equal((await state(p)).text, s.text, "nothing arrives after the pause");
    await p.screenshot({ path: path.join(out, "paused.png") });
    await p.keyboard.press(`${mod}+Enter`);
    await p.waitForFunction((n) => window.weft.active.spans.length > n && window.weft.get().inspector?.mode === "paused", s.spans, { timeout: 15000 });
    const s2 = await state(p);
    assert.equal(s2.active, s.active);
    assert.ok(s2.text.startsWith(s.text));
    await p.keyboard.press("Enter"); // the preselected alternative
    await p.waitForFunction((id) => window.weft.get().loom.activeId !== id, s2.active);
    const s3 = await state(p);
    assert.equal(s3.nodes, s2.nodes + 1);
    assert.equal(await p.evaluate((id) => window.weft.get().loom.nodes[id].text, s2.active), s2.text);
    return p;
  },

  async "mid-document edit keeps the prefix, forks once, undoes natively, and rescores"() {
    const p = await open();
    const s0 = await state(p);
    const t = await token(p, " heartbeat");
    const before = await p.evaluate((i) => JSON.stringify(window.weft.active.spans.slice(0, i)), t.index);
    await p.focus(".weft-surface");
    await p.evaluate((o) => window.weft.surface.setSelection(o + 1, o + 10), t.start);
    await p.keyboard.type("bell");
    const s1 = await state(p);
    assert.equal(s1.nodes, s0.nodes + 1);
    assert.equal(s1.dirty, true);
    assert.equal(s1.text, s0.text.replace(" heartbeat", " bell"));
    assert.equal(await surfaceText(p), s1.text);
    assert.equal(s1.until, t.start);
    assert.equal(await p.evaluate(() => JSON.stringify(window.weft.active.spans)), before);
    assert.deepEqual((await layers(p))["weft-unscored"].at(-1), [t.start, s1.text.length]);
    await p.screenshot({ path: path.join(out, "edited.png") });
    // The browser groups the typing into steps of its own choosing.
    let steps = 0;
    while ((await surfaceText(p)) !== s0.text && steps < 5) await p.keyboard.press(`${mod}+z`), steps++;
    assert.equal(await surfaceText(p), s0.text, "native undo restores the text");
    assert.equal((await state(p)).nodes, s0.nodes + 1);
    while (steps-- > 0) await p.keyboard.press(`${mod}+Shift+z`);
    assert.equal(await surfaceText(p), s1.text, "native redo");
    await p.keyboard.press(`${mod}+Shift+r`);
    await p.waitForFunction((n) => window.weft.active.scoredUntilOffset === n, s1.text.length);
    const l = await layers(p);
    assert.ok(l["weft-prov-override"].some(([a, b]) => a <= t.start + 1 && b >= t.start + 5), "the odd word is a surprising override");
    const after = await p.evaluate((i) => window.weft.active.spans.slice(0, i).map((x) => x.chosenLogprob), t.index);
    assert.deepEqual(after, JSON.parse(before).map((x) => x.chosenLogprob), "prefix scores are unchanged");
    return p;
  },

  async "fork storm runs three branches in parallel and stops cleanly"() {
    const p = await open();
    const s0 = await state(p);
    const t = await token(p, " silence");
    await p.focus(".weft-surface");
    await p.evaluate((o) => window.weft.surface.setSelection(o + 2), t.start);
    await p.keyboard.press(`${mod}+Shift+f`);
    await p.waitForFunction(() => window.weft.get().streaming.size === 3);
    const seeds = await p.evaluate(({ start, known }) => Object.values(window.weft.get().loom.nodes).filter((n) => n.forkCharOffset === start && !known.includes(n.id)).map((n) => n.spans.find((x) => x.start === start).text), { start: t.start, known: [] });
    assert.deepEqual(seeds, t.topK.slice(0, 3).map((c) => c.token));
    await p.waitForTimeout(300);
    await p.screenshot({ path: path.join(out, "storm.png") });
    await p.evaluate(() => window.weft.stopAll());
    const sizes = () => p.evaluate(() => Object.values(window.weft.get().loom.nodes).map((n) => n.text.length).join());
    const a = await sizes();
    await p.waitForTimeout(200);
    assert.equal(await sizes(), a);
    assert.equal((await state(p)).nodes, s0.nodes + 3);
    return p;
  },

  async "option-hover peeks at the token under the pointer, on every wrapped and scrolled line"() {
    const p = await open({ context: { viewport: { width: 760, height: 480 } } });
    for (const top of [0, 180, 333]) {
      await p.evaluate((y) => (document.querySelector(".weft-surface").scrollTop = y), top);
      const r = await roundTrip(p);
      assert.ok(r.checked > 10, `checked ${r.checked}`);
      assert.deepEqual(r.wrong, []);
    }
    await p.evaluate(() => (document.querySelector(".weft-surface").scrollTop = 0));
    const t = await token(p, " patient");
    const r = await rectOf(p, t);
    await p.keyboard.down("Alt");
    await p.mouse.move(r.x + r.width / 2, r.y + r.height / 2);
    await p.waitForSelector('[data-inspector][data-mode="peek"]');
    assert.match(await p.textContent("[data-inspector]"), /patient/);
    await p.keyboard.up("Alt");
    await p.waitForSelector("[data-inspector]", { state: "detached" });
    return p;
  },

  async "geometry clone agrees with native geometry when it is needed"() {
    const p = await open({ context: { viewport: { width: 760, height: 480 } }, init: () => delete Document.prototype.caretPositionFromPoint });
    await p.evaluate(() => (document.querySelector(".weft-surface").scrollTop = 120));
    const r = await roundTrip(p);
    assert.ok(r.checked > 10);
    assert.deepEqual(r.wrong, []);
    const diff = await p.evaluate(() => {
      const el = document.querySelector(".weft-surface");
      return Math.max(...window.weft.active.spans.filter((s) => s.text.trim()).map((s) => {
        const a = [...el.createValueRange(s.start, s.end).getClientRects()].filter((x) => x.width).at(-1);
        const b = window.weft.surface.getRectForRange(s.start, s.end);
        return Math.max(Math.abs(a.left - b.left), Math.abs(a.top - b.top), Math.abs(a.width - b.width));
      }));
    });
    assert.ok(diff < 1, `clone is off by ${diff}px`);
    return p;
  },

  async "outdated page: gets the current one after an update, and never loops"() {
    const ctx = await browser.newContext();
    const p = await ctx.newPage();
    p.setDefaultTimeout(8000);
    p.errors = []; // the missing file is reported in the console, as it should be
    let asked = 0;
    let outdated = (n) => n === 1;
    await p.route((u) => u.href.split(/[?#]/)[0] === URL_, async (route) => {
      const html = await (await route.fetch()).text();
      await route.fulfill({ contentType: "text/html", body: outdated(++asked) ? html.replace(/(<script type="module"[^>]* src=")[^"]*(main|index)[^"]*/, "$1./assets/index-gone.js") : html });
    });
    await p.route("**/index-gone.js", (route) => route.fulfill({ status: 404, body: "" }));
    await p.goto(URL_);
    await p.waitForSelector(".weft-surface");
    assert.equal(asked, 3, "the kept page, a look at the current one, one reload");
    // If the current page is broken too, say so instead of staying blank or reloading forever.
    outdated = () => true;
    asked = 0;
    await p.evaluate(() => sessionStorage.clear());
    await p.goto(URL_);
    await p.getByRole("button", { name: "try again" }).waitFor();
    await p.waitForTimeout(500);
    assert.equal(asked, 2, "no reload when the current page names the same file");
    // A host that keeps switching between two versions gets one reload, not a loop.
    outdated = (n) => n % 2 === 1;
    asked = 0;
    await p.goto(URL_);
    await p.getByRole("button", { name: "try again" }).waitFor();
    await p.waitForTimeout(500);
    assert.equal(asked, 4, "one reload at most");
    return p;
  },

  async "CodeMirror fallback: same ranges, same layout, same behaviour"() {
    const [p, q] = await Promise.all([open(), open({ init: noOpaqueRange })]);
    assert.equal(await q.evaluate(() => window.weft.surface.engine), "codemirror");
    assert.equal(await q.locator("textarea.weft-surface").count(), 0);
    assert.equal(await surfaceText(q), await surfaceText(p));
    const measure = (x) => x.evaluate(() => window.weft.active.spans.slice(0, 90).filter((s) => s.text.trim()).map((s) => { const r = window.weft.surface.getRectForRange(s.start, s.end); return [r.left, r.top, r.width]; }));
    const [a, b] = await Promise.all([measure(p), measure(q)]);
    const off = Math.max(...a.map((r, i) => Math.max(...r.map((v, k) => Math.abs(v - b[i][k])))));
    assert.ok(off < 1.5, `token boxes differ by up to ${off}px`);
    const paint = await colour(q);
    assert.ok(paint.warm > 8000, JSON.stringify(paint));
    await q.screenshot({ path: path.join(out, "codemirror.png") });
    assert.deepEqual((await roundTrip(q)).wrong, []);
    const t = await token(q, " about");
    await q.click(".cm-content");
    await q.evaluate((o) => window.weft.surface.setSelection(o + 1), t.start);
    await q.keyboard.press(`${mod}+i`);
    await q.locator('[data-alt="other"]').first().click();
    await idle(q);
    await q.keyboard.press(`${mod}+BracketLeft`);
    const s = await state(q);
    await q.evaluate(() => window.weft.surface.setSelection(5));
    await q.keyboard.type("X");
    assert.equal(await surfaceText(q), `${s.text.slice(0, 5)}X${s.text.slice(5)}`);
    await q.keyboard.press(`${mod}+z`);
    assert.equal(await surfaceText(q), s.text);
    assert.deepEqual(q.errors, []);
    // Switching back by hand is refused; on a capable browser both engines can be chosen live.
    await p.evaluate(() => window.weft.settings({ engine: "codemirror" }));
    await p.waitForSelector(".weft-surface-cm");
    await p.evaluate(() => window.weft.settings({ engine: "auto" }));
    await p.waitForSelector("textarea.weft-surface");
    assert.equal(await surfaceText(p), (await state(p)).text);
    return p;
  },

  async "folding phone: tap to inspect, two halves when open, and folding keeps your place"() {
    // The sizes Safari gives a page on an iPhone Duo, closed and open. Safari has no OpaqueRange.
    const closed = { width: 382, height: 580 };
    const inner = { width: 951, height: 543 };
    const p = await open({ init: noOpaqueRange, context: { viewport: closed, hasTouch: true, isMobile: true } });
    const box = (sel) => p.evaluate((q) => document.querySelector(q)?.getBoundingClientRect().toJSON(), sel);
    const tap = async (text) => {
      const r = await rectOf(p, await token(p, text));
      await p.touchscreen.tap(r.x + r.width / 2, r.y + r.height / 2);
      await p.waitForFunction((t) => window.weft.inspectedSpan()?.text === t, text);
    };
    const fits = async (where) => assert.deepEqual(await p.evaluate(() => [document.documentElement.scrollWidth <= innerWidth, [...document.querySelectorAll("header button, footer button, footer span")].filter((e) => e.offsetWidth > 1 && e.getBoundingClientRect().right > innerWidth + 1).length]), [true, 0], where);

    await fits("closed");
    assert.ok((await box("header")).height + (await box("[data-testid=lens-bar]")).height < 145, "controls stay compact");
    assert.equal(await p.locator("aside").count(), 0);
    await tap(" beneath");
    const sheet = await box("[data-inspector]");
    const word = await rectOf(p, await token(p, " beneath"));
    assert.ok(sheet.width === closed.width && word.bottom <= sheet.top, "the sheet leaves its token visible");
    assert.equal(await p.evaluate(() => document.querySelector(".cm-content").inputMode), "none", "inspecting does not raise the keyboard");
    for (const h of await p.evaluate(() => [...document.querySelectorAll("[data-inspector] button")].map((b) => b.offsetHeight))) assert.ok(h >= 40, `finger-sized: ${h}`);

    // The editor keeps its own look when it gains and loses focus.
    const look = () => p.evaluate(() => { const c = getComputedStyle(document.querySelector(".cm-content")); return [c.fontFamily, c.fontSize, c.padding, document.querySelector(".cm-editor").classList.contains("weft-surface-cm")]; });
    await p.getByLabel("Close inspector").click();
    await p.evaluate(() => document.activeElement.blur());
    const blurred = await look();
    await p.getByRole("button", { name: "Write", exact: true }).click();
    assert.ok(await p.evaluate(() => document.activeElement.classList.contains("cm-content") && document.activeElement.inputMode !== "none"));
    assert.deepEqual(await look(), blurred);
    assert.equal(blurred[3], true);

    // A keyboard for the search box leaves the text alone; one for the text keeps the lines above the caret in view.
    const keyboard = (up, height = 270) => p.evaluate(([up, height]) => {
      const v = window.visualViewport;
      if (up) Object.defineProperty(v, "height", { value: height, configurable: true });
      else delete v.height;
      v.dispatchEvent(new Event("resize"));
      return new Promise((r) => setTimeout(() => requestAnimationFrame(() => requestAnimationFrame(r)), 200));
    }, [up, height]);
    const scrolled = () => p.evaluate(() => document.querySelector(".cm-scroller").scrollTop);
    await p.evaluate(() => { document.activeElement.blur(); window.weft.surface.setSelection(window.weft.active.text.length); document.querySelector(".cm-scroller").scrollTop = 0; window.weft.openPanel("palette"); });
    await p.getByLabel("Search commands").focus();
    await keyboard(true);
    assert.equal(await scrolled(), 0, "searching does not move the text");
    // Unfolding with the keyboard up, Safari reports a negative height.
    await p.setViewportSize(inner);
    await keyboard(true, -126);
    const list = await box("#palette-list");
    assert.ok(list.height > 80 && list.bottom < inner.height / 2, `the list stays usable: ${JSON.stringify(list)}`);
    await p.evaluate(() => document.activeElement.blur());
    await p.waitForFunction(() => document.querySelector("footer")?.getBoundingClientRect().bottom === innerHeight, null, { timeout: 3000 });
    await p.getByLabel("Search commands").focus();
    await p.setViewportSize(closed);
    // And folding again, one that is far too small.
    const appHeight = () => p.evaluate(() => parseFloat(document.documentElement.style.getPropertyValue("--app-height")));
    for (const wrong of [144, 213]) {
      await keyboard(true, wrong);
      assert.equal(await appHeight(), closed.height / 2, `after a fold, a reading of ${wrong} is not believed`);
    }
    // Without a fold, a tall keyboard on a small phone can truly leave that little.
    await keyboard(false);
    await p.evaluate(() => document.activeElement.blur());
    await keyboard(false);
    await p.getByLabel("Search commands").focus();
    await keyboard(true, 213);
    assert.equal(await appHeight(), 213, "without a fold, a small height is believed");
    await keyboard(false);
    await p.evaluate(() => window.weft.openPanel(null));
    const before = await p.evaluate(() => {
      window.weft.surface.focus();
      const r = document.createRange();
      r.setStart(document.querySelector(".cm-content"), 0);
      r.setEnd(getSelection().focusNode, getSelection().focusOffset);
      return r.toString().length;
    });
    assert.ok(before > 500, `focusing keeps the caret where it was, not at the start: ${before}`);
    await keyboard(true);
    // Waits rather than sleeps: the scroll runs on the next painted frame, which can be late on a busy machine.
    const lastWordsShow = () => p.waitForFunction(() => {
      const b = document.querySelector("[data-canvas]").getBoundingClientRect();
      const s = window.weft.active.spans.findLast((s) => s.text.trim());
      const r = window.weft.surface.getRectForRange(s.start, s.end);
      return r && r.top >= b.top && r.bottom <= b.bottom;
    }, null, { timeout: 5000 });
    await lastWordsShow();
    // The same when the caret starts out at the very top edge, as it can after unfolding.
    await keyboard(false);
    await p.evaluate(() => { const c = document.querySelector(".cm-scroller"); c.scrollTop += window.weft.surface.view.coordsAtPos(window.weft.active.text.length).top - c.getBoundingClientRect().top - 2; });
    await keyboard(true);
    await lastWordsShow();
    await keyboard(false);
    await p.evaluate(() => document.activeElement.blur());

    // Unfold: the line being read stays put, and the tools appear on the other half.
    await p.getByRole("button", { name: "Inspect", exact: true }).click();
    const top = () => p.evaluate(() => { const b = document.querySelector("[data-canvas]").getBoundingClientRect(); return window.weft.active.spans.find((s) => window.weft.surface.getRectForRange(s.start, s.end)?.top >= b.top)?.start; });
    await p.evaluate(() => (document.querySelector(".cm-scroller").scrollTop = 420));
    await p.waitForTimeout(300);
    const reading = await top();
    await p.setViewportSize(inner);
    await p.locator("aside").waitFor();
    await p.waitForTimeout(300);
    assert.ok(Math.abs((await top()) - reading) < 60, `kept its place: ${reading} -> ${await top()}`);
    await fits("open");
    assert.equal((await box("main")).right, inner.width / 2);
    assert.equal((await box("aside")).left, inner.width / 2);
    await p.evaluate(() => (document.querySelector(".cm-scroller").scrollTop = 0));
    await tap(" beneath");
    assert.equal((await box("[data-inspector]")).left, inner.width / 2);
    await p.screenshot({ path: path.join(out, "duo-open.png") });

    await p.setViewportSize(closed);
    await p.waitForFunction(() => !document.querySelector("aside"));
    await p.waitForFunction(() => document.querySelector("[data-inspector]").getBoundingClientRect().left === 0);
    await p.screenshot({ path: path.join(out, "duo-closed.png") });
    return p;
  },

  async "relief: surprising words stand up, and stay under their words while the text scrolls"() {
    let last;
    for (const init of [undefined, noOpaqueRange]) {
      if (last) await last.context().close();
      const p = (last = await open({ init, context: { viewport: { width: 1000, height: 700 } } }));
      const up = async (when) => {
        await p.waitForTimeout(500);
        const { page, raised } = await tiles(p);
        assert.ok(raised.length >= 3, `${when}: enough words to look at, ${raised.length}`);
        const lit = raised.filter((v) => v > page + 12).length;
        assert.ok(lit >= raised.length * 0.8, `${when}: ${lit} of ${raised.length} tiles are lighter than the page (${page}): ${raised}`);
      };
      await up("at rest");
      await p.mouse.move(300, 300);
      await p.mouse.wheel(0, 230);
      await up("scrolled");
      await p.evaluate(() => window.weft.setLens("clean"));
      await p.waitForTimeout(700);
      const flat = await tiles(p);
      assert.ok(flat.raised.filter((v) => v > flat.page + 12).length === 0, `clean lies flat: ${flat.raised} on ${flat.page}`);
      await p.evaluate(() => { window.weft.setLens("surprise"); document.querySelector(".cm-scroller, textarea.weft-surface").scrollTop = 0; });
      await p.waitForTimeout(500);
      // Text that goes on below the page must not show through on the controls.
      const clip = await p.evaluate(() => { const b = document.querySelector("[data-canvas]").getBoundingClientRect(); return { x: 0, y: b.bottom, width: b.width, height: innerHeight - b.bottom }; });
      const below = await p.evaluate(() => { const s = window.weft.active.spans.findLast((s) => s.chosenLogprob < -3); return window.weft.surface.getRectForRange(s.start, s.end)?.top ?? Infinity; });
      assert.ok(below > clip.y, "there are raised words below the page");
      const on = await still(p, clip);
      await p.addStyleTag({ content: ".weft-relief { visibility: hidden }" });
      const off = await still(p, clip);
      if (!on.equals(off)) for (const [n, png] of [["on", on], ["off", off]]) fs.writeFileSync(path.join(out, `controls-${n}.png`), png);
      assert.ok(on.equals(off), "no tiles on the controls: see controls-on.png and controls-off.png");
    }
    return last;
  },

  async "relief: tiles stay under their words in a long text, while CodeMirror revises its guesses of the heights"() {
    const p = await open({ init: noOpaqueRange, context: { viewport: { width: 951, height: 585 }, hasTouch: true, isMobile: true } });
    await p.evaluate(async () => {
      const l = structuredClone(window.weft.get().loom);
      const r = l.nodes[l.rootId];
      const spans = [];
      let text = "";
      // Paragraphs of very different lengths, so that the guesses are wrong
      for (let k = 0; spans.length < 10000; k++) {
        for (const s of r.spans) spans.push({ ...s, start: s.start + text.length, end: s.end + text.length, index: spans.length });
        text += r.text + [" ", "\n\n", " ", " ", "\n"][k % 5];
      }
      const node = { ...r, text: text.slice(0, spans.at(-1).end), spans, childrenIds: [], scoredUntilOffset: spans.at(-1).end };
      await window.weft.importFile(new File([JSON.stringify({ format: "weft.loom", ...l, id: "long", nodes: { [r.id]: node }, activeId: r.id })], "long.loom.json"));
    });
    assert.ok((await state(p)).spans > 10000);
    const height = () => p.evaluate(() => document.querySelector(".cm-scroller").scrollHeight);
    const scroll = (by, times) => p.evaluate(async ([by, times]) => {
      const c = document.querySelector(".cm-scroller");
      for (let i = 0; i < times; i++) { c.scrollTop += by; await new Promise(requestAnimationFrame); }
    }, [by, times]);
    const first = await height();
    for (const [what, by, times] of [["down in steps", 90, 70], ["after a jump", 20000, 1], ["back up", -70, 40]]) {
      await scroll(by, times);
      await p.waitForTimeout(500);
      const { page, raised } = await tiles(p);
      const lit = raised.filter((v) => v > page + 12).length;
      await p.screenshot({ path: path.join(out, `long-${what.replaceAll(" ", "-")}.png`) });
      assert.ok(raised.length >= 3 && lit === raised.length, `${what}: ${lit} of ${raised.length} words have their tile (${raised} on ${page})`);
    }
    assert.notEqual(await height(), first, "the heights were revised on the way");
    return p;
  },

  async "relief: without WebGL, colour says the same"() {
    const p = await open({ init: NO_WEBGL });
    assert.equal(await p.evaluate(() => "relief" in document.documentElement.dataset), false);
    const painted = await colour(p);
    assert.ok(painted.warm > 5000, `washes are painted: ${JSON.stringify(painted)}`);
    assert.equal(await p.getByTestId("tilt").count(), 0, "nothing to tilt");
    await p.keyboard.press("Alt+t");
    assert.equal(await p.evaluate(() => window.weft.get().tilted), false);
    return p;
  },

  async "relief: the tiles come back every time the browser takes their memory"() {
    // iOS does this to pages in the background, as often as it likes.
    const q = await open();
    const lose = async (sel) => {
      await q.evaluate((s) => document.querySelector(s).getContext("webgl2").getExtension("WEBGL_lose_context").loseContext(), sel);
      await q.waitForFunction(() => !("relief" in document.documentElement.dataset));
      await q.waitForFunction(() => "relief" in document.documentElement.dataset && document.querySelectorAll(".weft-relief canvas").length === 1);
    };
    for (let i = 0; i < 4; i++) {
      await q.waitForTimeout(1100);
      await lose(".weft-relief canvas");
    }
    await q.getByTestId("tilt").click();
    await q.waitForTimeout(800);
    await lose(".weft-side");
    assert.equal(await q.locator(".weft-side").count(), 0, "a page seen from the side lies flat rather than going blank");
    await q.waitForTimeout(500);
    const { page, raised } = await tiles(q);
    assert.ok(raised.filter((v) => v > page + 12).length >= raised.length * 0.8, "the tiles come back");
    return q;
  },

  async "switching branches: the words both share stay where they are, and the change is on the screen"() {
    const pages = await Promise.all([[951, 585, noOpaqueRange], [382, 580, noOpaqueRange], [951, 585, () => {}]].map(async ([width, height, init]) => {
      const p = await open({ init, context: { viewport: { width, height }, hasTouch: true, isMobile: true } });
      const got = await p.evaluate(async () => {
        const w = window.weft, { scroller } = w.surface, wait = (ms) => new Promise((k) => setTimeout(k, ms));
        const { nodes, rootId } = w.get().loom;
        const y = (at) => w.surface.getRectForRange(at, at + 1)?.top - scroller.getBoundingClientRect().top;
        const found = [];
        for (const n of Object.values(nodes).filter((n) => n.parentId === rootId)) {
          for (const from of ["top", "end", "middle"]) for (const [a, b, caret] of [[rootId, n.id, n.forkCharOffset], [n.id, rootId, 1e6]]) {
            w.activate(a, 0);
            await wait(60);
            scroller.scrollTop = { top: 0, end: 1e6, middle: 200 }[from];
            await wait(60);
            const was = w.active.text, fork = y(n.forkCharOffset), at = scroller.scrollTop;
            w.activate(b, caret);
            const now = w.active.text;
            let k = 0;
            while (k < now.length && now[k] === was[k]) k++;
            await wait(60);
            found.push({ from, to: b === rootId ? "trunk" : "branch", fork, moved: scroller.scrollTop - at, change: y(Math.min(k, now.length - 1)), view: scroller.clientHeight });
          }
        }
        return found;
      });
      assert.ok(got.length >= 12);
      // A branch from the very start has nothing in it yet.
      assert.equal(await p.evaluate(async () => {
        const w = window.weft;
        w.surface.setSelection(0);
        w.branchFromCaret();
        const { text } = w.active;
        await new Promise((k) => setTimeout(k, 60));
        w.stopAll();
        return text;
      }), "");
      for (const g of got) {
        const says = JSON.stringify(g);
        assert.ok(g.change >= 0 && g.change < g.view - 20, `the change can be seen: ${says}`);
        // In view, clear of where the page fades out: then nothing has to move. Where the two part may lie a word later.
        if (g.fork > 20 && g.fork < g.view - 100) assert.equal(g.moved, 0, says);
        // Just below: no further than that takes. Further off than half a view: to the middle.
        else if (g.from === "top" && g.fork < g.view * 1.4) assert.ok(g.moved < g.fork - g.view + 160, `no further than needed: ${says}`);
      }
      return p;
    }));
    for (const p of pages.slice(1)) await p.context().close();
    return pages[0];
  },

  async "motion: a new branch leaves shared tiles alone, a new lens takes all of them along, and then nothing is drawn"() {
    const pages = await Promise.all([[951, 585, true], [382, 580, true], [951, 585, false]].map(async ([width, height, codeMirror]) => {
      const p = await open({ init: codeMirror ? WATCH_TILES_CM : WATCH_TILES, context: { viewport: { width, height }, hasTouch: true, isMobile: true, colorScheme: "dark" } });
      await p.waitForTimeout(700);
      const { trunk, branch, fork } = await p.evaluate(() => {
        const { nodes, rootId } = window.weft.get().loom;
        const n = Object.values(nodes).filter((n) => n.parentId === rootId)[2];
        return { trunk: rootId, branch: n.id, fork: n.forkCharOffset };
      });
      const go = (id) => `window.weft.activate(${JSON.stringify(id)}, ${fork})`;
      const lens = (l) => `document.querySelector('[data-lens-button="${l}"]').click()`;

      // Once there and back, so that the page need not scroll any more
      await p.evaluate((f) => window.__film(f, 700), go(branch));
      for (const [id, name] of [[trunk, "to the trunk"], [branch, "to the branch"]]) {
        const { before, frames, late } = await p.evaluate((f) => window.__film(f, 700), go(id));
        const after = frames.at(-1).tiles;
        const same = (a, b) => a.x === b.x && a.y === b.y && a.w === b.w;
        const shared = before.filter((t) => after.some((u) => same(t, u) && u.z === t.z));
        const old = before.filter((t) => !after.some((u) => same(t, u)));
        const fresh = after.filter((t) => !before.some((u) => same(t, u)));
        assert.ok(shared.length > 20 && old.length > 2 && fresh.length > 2, `${name}: ${[shared, old, fresh].map((l) => l.length)}`);
        for (const { t, tiles } of frames) {
          for (const s of shared) assert.ok(tiles.some((u) => same(s, u) && u.z === s.z && u.colour === s.colour), `${name}: a shared tile stands still at ${t} ms`);
          for (const o of old) {
            const now = tiles.find((u) => same(o, u) && u.z > 0)?.z ?? 0;
            assert.ok(now <= o.z + 0.01 && (t < 115 || now === 0), `${name}: an old tile sinks, ${now} of ${o.z} px at ${t} ms`);
          }
          for (const f of fresh) {
            const now = tiles.find((u) => same(f, u))?.z ?? 0;
            assert.ok(Math.abs(now) <= Math.abs(f.z) + 0.01 && (t > 99 || now === 0), `${name}: a new tile rises later, ${now} of ${f.z} px at ${t} ms`);
          }
        }
        assert.ok(frames.at(-1).t < 420, `${name}: over after ${frames.at(-1).t} ms`);
        assert.equal(late, 0, `${name}: then nothing is drawn`);
      }

      for (const l of ["fork", "clean", "provenance", "surprise"]) {
        const { before, frames, late } = await p.evaluate((f) => window.__film(f, 600), lens(l));
        const z = (tiles, t) => tiles.find((u) => u.x === t.x && u.y === t.y)?.z ?? 0;
        const after = frames.at(-1).tiles;
        for (const t of [...before, ...after]) {
          const [from, to] = [z(before, t), z(after, t)];
          let last = from;
          for (const f of frames) {
            const now = z(f.tiles, t);
            assert.ok(to >= from ? now >= last - 0.01 && now <= to + 0.01 : now <= last + 0.01 && now >= to - 0.01, `${l}: from ${from} to ${to} px without a detour, ${now} at ${f.t} ms`);
            last = now;
          }
        }
        assert.ok(frames.at(-1).t < 300, `${l}: over after ${frames.at(-1).t} ms`);
        assert.equal(late, 0, `${l}: then nothing is drawn`);
      }
      assert.equal(await p.evaluate(() => document.querySelectorAll("[data-sliding]").length), 0, "the key has arrived");

      // Whatever comes in between, the page ends up as if it had been opened that way.
      const rest = () => p.evaluate(() => window.__rest());
      const right = async (what) => {
        await p.waitForTimeout(700);
        const got = await rest();
        await p.evaluate(() => document.documentElement.toggleAttribute("data-font", true)); // measures everything again
        await p.emulateMedia({ reducedMotion: "reduce" });
        await p.waitForTimeout(150);
        const want = await rest();
        await p.emulateMedia({ reducedMotion: "no-preference" });
        assert.deepEqual(got, want, what);
      };
      await p.evaluate(async ([a, b]) => { for (const id of [a, b, a, b, a]) { window.weft.activate(id, 0); await new Promise((r) => setTimeout(r, 45)); } }, [trunk, branch]);
      await right("branches one after the other");
      await p.evaluate(async (id) => { window.weft.activate(id, 0); await new Promise((r) => setTimeout(r, 60)); window.weft.setLens("fork"); await new Promise((r) => setTimeout(r, 60)); window.weft.setLens("surprise"); }, branch);
      await right("a new lens while the branch is still changing");
      await p.evaluate(async (id) => { window.weft.setLens("clean"); await new Promise((r) => setTimeout(r, 40)); window.weft.activate(id, 0); await new Promise((r) => setTimeout(r, 40)); window.weft.setLens("surprise"); }, trunk);
      await right("another branch while the tiles sink for the clean lens");
      await p.evaluate(async () => { window.weft.branchFromCaret(); await new Promise((r) => setTimeout(r, 50)); });
      await idle(p);
      await right("a branch that is being written while it opens");

      // Clean on both sides: there is nothing to move, so hardly anything is drawn.
      await p.evaluate(() => window.weft.setLens("clean"));
      await p.waitForTimeout(500);
      const bare = await p.evaluate((f) => window.__film(f, 500), go(branch));
      assert.ok(bare.frames.length <= 3, `${bare.frames.length} pictures of an empty page`);
      return p;
    }));
    for (const p of pages.slice(1)) await p.context().close();
    return pages[0];
  },

  async "motion: with Reduce Motion a change is there at once, and the tilted page takes it too"() {
    const p = await open({ init: WATCH_TILES_CM, context: { viewport: { width: 951, height: 585 }, hasTouch: true, isMobile: true, reducedMotion: "reduce" } });
    await p.waitForTimeout(700);
    const change = async (f) => {
      const { frames, late } = await p.evaluate((f) => window.__film(f, 400), f);
      for (const g of frames) assert.deepEqual(g.tiles, frames.at(-1).tiles, `${f}: the first picture is the last`);
      assert.equal(late, 0);
      assert.equal(await p.evaluate(() => document.getAnimations().filter((a) => a.effect.pseudoElement === "::before" && a.effect.target.matches(".trough-key")).length), 0, "the key does not slide");
    };
    const other = `window.weft.activate(Object.values(window.weft.get().loom.nodes).filter((n) => n.parentId)[2].id, 0)`;
    await change(other);
    await change(`document.querySelector('[data-lens-button="fork"]').click()`);
    await change(`document.querySelector('[data-lens-button="surprise"]').click()`);

    await p.emulateMedia({ reducedMotion: "no-preference" });
    await p.evaluate(() => window.weft.tilt(true));
    await p.waitForTimeout(1100);
    for (const f of [`window.weft.activate(window.weft.get().loom.rootId, 0)`, `window.weft.setLens("fork")`]) {
      const { frames, late } = await p.evaluate((f) => window.__film(f, 700), f);
      assert.ok(frames.length > 4, "it moves, seen from the side as well");
      assert.equal(late, 0, "and rests");
    }
    return p;
  },

  async "relief: in the dark the page is calm, and taller words are lighter"() {
    for (const init of [noOpaqueRange, () => {}]) {
      const p = await open({ init, context: { viewport: { width: 951, height: 585 }, hasTouch: true, isMobile: true, colorScheme: "dark" } });
      await p.waitForTimeout(800);
      const at = await p.evaluate(() => {
        const em = parseFloat(getComputedStyle(document.querySelector(".cm-scroller, textarea.weft-surface")).fontSize);
        const b = document.querySelector("[data-canvas]").getBoundingClientRect();
        const words = [];
        for (const s of window.weft.active.spans) {
          const r = window.weft.surface.getRectForRange(s.start, s.end);
          if (!r || r.width < 30 || r.bottom > b.bottom - 40 || r.top < b.top) continue;
          words.push({ nats: -s.chosenLogprob, points: [0.2, 0.35, 0.5, 0.65, 0.8].map((k) => [r.left + r.width * k, r.top + r.height / 2 + em * 0.66]) });
        }
        const rail = document.querySelector("aside").getBoundingClientRect();
        const bare = Array.from({ length: 400 }, (_, i) => [rail.right - 190 + (i % 20) * 7.3, rail.top + rail.height * 0.55 + Math.floor(i / 20) * 2.9]);
        return { words, bare };
      });
      const got = await light(p, [...at.bare, ...at.words.flatMap((w) => w.points)]);
      const bare = got.slice(0, 400);
      const mean = bare.reduce((a, b) => a + b) / 400;
      const rough = Math.sqrt(bare.reduce((a, b) => a + (b - mean) ** 2, 0) / 400);
      assert.ok(rough > 0.2 && rough < 2, `the plaster is felt more than seen: ${rough.toFixed(2)}`);
      // The middle one of five: a neighbour's shadow may lie across some, and the next line may throw light on others.
      const top = (from, to) => {
        const v = at.words.flatMap((w, i) => (w.nats >= from && w.nats < to ? [got.slice(400 + i * 5, 405 + i * 5).sort((a, b) => a - b)[2]] : []));
        assert.ok(v.length, `words from ${from} to ${to} nats`);
        return v.reduce((a, b) => a + b) / v.length;
      };
      const steps = [mean, top(1.3, 3), top(4, 6), top(7, 99)];
      for (let i = 1; i < 4; i++) assert.ok(steps[i] > steps[i - 1] + 8, `each step up is lighter: ${steps.map(Math.round)}`);
      if (init === noOpaqueRange) await p.context().close();
      else return p;
    }
  },

  async "moving light: off by default, moves only the light, and rests when the phone does"() {
    const init = () => {
      delete HTMLTextAreaElement.prototype.createValueRange;
      window.__draws = 0;
      window.__ears = 0;
      const { drawArrays } = WebGL2RenderingContext.prototype;
      WebGL2RenderingContext.prototype.drawArrays = function (...a) { window.__draws++; return drawArrays.apply(this, a); };
      const add = window.addEventListener, remove = window.removeEventListener;
      window.addEventListener = function (type, ...a) { if (type === "deviceorientation") window.__ears++; return add.call(this, type, ...a); };
      window.removeEventListener = function (type, ...a) { if (type === "deviceorientation") window.__ears--; return remove.call(this, type, ...a); };
      /** Turns the phone, one reading every 16 ms */
      window.__turn = async (ms, pose) => {
        const from = performance.now();
        for (let t = 0; t < ms; t = performance.now() - from) {
          const [beta, gamma] = pose(t);
          window.dispatchEvent(new DeviceOrientationEvent("deviceorientation", { alpha: 0, beta, gamma }));
          await new Promise((r) => setTimeout(r, 16));
        }
      };
    };
    const p = await open({ init, context: { viewport: { width: 951, height: 585 }, hasTouch: true, isMobile: true } });
    await p.waitForTimeout(700);
    const ears = () => p.evaluate(() => window.__ears);
    const draws = (ms, how) => p.evaluate(async ([ms, how]) => {
      const n = window.__draws;
      await window.__turn(ms, new Function("t", `return ${how}`));
      return window.__draws - n;
    }, [ms, how]);
    const clip = await p.evaluate(() => { const b = document.querySelector("[data-canvas]").getBoundingClientRect(); return { x: b.x, y: b.y, width: b.width, height: b.height }; });
    const places = () => p.evaluate(() => JSON.stringify([
      window.weft.active.spans.slice(0, 60).map((s) => window.weft.surface.getRectForRange(s.start, s.end)?.toJSON()),
      document.querySelector(".cm-scroller").scrollTop, document.querySelector(".weft-relief canvas").style.transform]));
    /** Which pixels are solid ink, and how many of the others differ */
    const compare = (a, b) => p.evaluate(async (pictures) => {
      const [x, y] = await Promise.all(pictures.map(async (b64) => {
        const bmp = await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
        const c = new OffscreenCanvas(bmp.width, bmp.height).getContext("2d");
        c.drawImage(bmp, 0, 0);
        return c.getImageData(0, 0, bmp.width, bmp.height).data;
      }));
      let ink = 0, moved = 0, other = 0;
      for (let i = 0; i < x.length; i += 4) {
        const u = x[i] + x[i + 1] + x[i + 2], v = y[i] + y[i + 1] + y[i + 2];
        if (u < 150 || v < 150) { ink++; if (Math.abs(u - v) > 60) moved++; }
        else if (Math.abs(u - v) > 12) other++;
      }
      return { ink, moved, other };
    }, [a.toString("base64"), b.toString("base64")]);

    assert.equal(await p.evaluate(() => window.weft.get().settings.movingLight), false);
    assert.equal(await ears(), 0, "off: it does not even listen");
    assert.equal(await draws(400, "[40 + t / 20, 0]"), 0);

    await p.getByLabel("Settings", { exact: true }).click();
    const keys = p.getByRole("group", { name: "Moving light" });
    await keys.getByRole("button", { name: "On" }).click();
    await draws(200, "[40, 0]");
    assert.equal(await keys.getByRole("button", { name: "On" }).getAttribute("aria-pressed"), "true");
    await p.getByLabel("Close settings").click();
    assert.equal(await ears(), 1);

    // The phone turns: the light moves, and nothing else does.
    await draws(300, "[40, 0]");
    const home = await still(p, clip);
    const at = await places();
    await p.evaluate(() => { window.__changes = 0; new MutationObserver((m) => (window.__changes += m.length)).observe(document.querySelector("[data-canvas]"), { subtree: true, childList: true, characterData: true, attributes: true }); });
    assert.ok(await draws(700, "[40 + Math.min(18, t / 30), Math.min(12, t / 40)]") > 15, "it redraws while the phone turns");
    assert.equal(await p.evaluate(() => window.__changes), 0, "the page itself was not touched");
    const away = await still(p, clip);
    const d = await compare(home, away);
    assert.ok(d.ink > 3000 && d.moved === 0, `the words stay perfectly still: ${JSON.stringify(d)}`);
    assert.ok(d.other > 5000, `the shadows moved: ${JSON.stringify(d)}`);
    assert.equal(await places(), at);
    const { page, raised } = await tiles(p);
    assert.ok(raised.length >= 5 && raised.every((v) => v > page + 12), `every tile is under its word: ${raised} on ${page}`);

    // At rest the sensor goes on talking, with noise. The light goes home once, and then nothing is drawn.
    await draws(4500, "[58, 12]");
    const back = await compare(home, await still(p, clip));
    assert.ok(back.moved === 0 && back.other < 50, `it is read by the same light as ever: ${JSON.stringify(back)}`);
    assert.equal(await draws(2500, "[58 + 0.3 * Math.sin(t * 0.05), 12 + 0.3 * Math.cos(t * 0.037)]"), 0, "at rest nothing is redrawn");

    // It takes a break while the page is seen from the side.
    await p.getByTestId("tilt").click();
    assert.equal(await ears(), 0);
    await p.getByTestId("tilt").click();
    await p.waitForFunction(() => !document.querySelector(".weft-side"));
    assert.equal(await ears(), 1);

    // Reduce Motion, switched on while it runs: the light goes home at once and stays there.
    await draws(100, "[40, 0]");
    await draws(600, "[40 + Math.min(18, t / 30), 0]");
    await p.emulateMedia({ reducedMotion: "reduce" });
    await p.waitForTimeout(300);
    assert.equal(await ears(), 0);
    assert.ok((await compare(home, await still(p, clip))).other < 50, "the light is back where it was");
    assert.equal(await draws(500, "[40 + t / 20, 0]"), 0);
    await p.getByLabel("Settings", { exact: true }).click();
    assert.equal(await keys.getByRole("button", { name: "On" }).isDisabled(), true);
    assert.equal(await p.getByText("your device is set to reduce motion").count(), 1);
    return p;
  },

  async "moving light: asks from a tap, and says so when it may not or cannot"() {
    // As in Safari: no asking without a tap, and one answer until it is restarted.
    const safari = (answer) => `delete HTMLTextAreaElement.prototype.createValueRange;
      window.__asked = 0;
      let tapped = false;
      addEventListener("click", () => { tapped = true; setTimeout(() => (tapped = false)); }, true);
      DeviceOrientationEvent.requestPermission = () => {
        if (sessionStorage.answer) return Promise.resolve(sessionStorage.answer);
        if (!tapped) return Promise.reject(new DOMException("needs a tap", "NotAllowedError"));
        window.__asked++;
        return Promise.resolve((sessionStorage.answer = "${answer}"));
      };`;
    const setting = async (p) => {
      await p.getByLabel("Settings", { exact: true }).click();
      const keys = p.getByRole("group", { name: "Moving light" });
      return { on: keys.getByRole("button", { name: "On" }), says: (text) => p.getByText(text).waitFor() };
    };
    const context = { viewport: { width: 951, height: 585 }, hasTouch: true, isMobile: true };
    const no = await open({ init: safari("denied"), context });
    const a = await setting(no);
    await a.on.click();
    await a.says("did not allow it");
    assert.equal(await a.on.getAttribute("aria-pressed"), "false", "it does not claim to be on");
    await no.context().close();

    const p = await open({ init: safari("granted"), context });
    let b = await setting(p);
    await b.on.click();
    assert.equal(await p.evaluate(() => window.__asked), 1, "asked once");
    await b.says("does not report how it is held"); // this computer has no such sensor
    assert.equal(await b.on.getAttribute("aria-pressed"), "false");
    await p.waitForTimeout(400);
    await p.reload();
    await p.waitForFunction(() => window.weft?.active);
    b = await setting(p);
    await b.says("does not report how it is held"); // still allowed, without a tap
    assert.equal(await p.evaluate(() => window.__asked), 0);
    // Safari was restarted: the wish is remembered, the answer is not.
    await p.evaluate(() => { sessionStorage.removeItem("answer"); });
    await p.reload();
    await p.waitForFunction(() => window.weft?.active);
    b = await setting(p);
    await b.says("wants to be asked again");
    await b.on.click();
    assert.equal(await p.evaluate(() => window.__asked), 1);
    return p;
  },

  async "relief: tilting the page is only for looking"() {
    const p = await open();
    const before = await state(p);
    const at = await rectOf(p, await token(p, " eleven"));
    const flat = async () => {
      await p.waitForFunction(() => !document.querySelector(".weft-side"));
      assert.equal(await p.getByTestId("tilt").getAttribute("aria-pressed"), "false");
    };
    await p.getByTestId("tilt").click();
    await p.waitForTimeout(900);
    assert.equal(await p.getByTestId("tilt").getAttribute("aria-pressed"), "true");
    assert.equal(await p.locator(".weft-side").count(), 1);
    const side = await colour(p);
    assert.ok(side.warm > 5000, `the coloured sides show: ${JSON.stringify(side)}`);
    await p.screenshot({ path: path.join(out, "tilt.png") });
    // A click lays the page flat, and neither moves the caret nor inspects.
    await p.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await flat();
    assert.deepEqual(await state(p), before);
    await p.keyboard.press("Alt+t");
    await p.locator(".weft-side").waitFor();
    await p.keyboard.press("Escape");
    await flat();
    // So does writing: the words have to be where they are typed.
    await p.keyboard.press("Alt+t");
    await p.locator(".weft-side").waitFor();
    await p.focus(".weft-surface");
    await p.keyboard.type("x");
    await flat();
    return p;
  },

  async "folding phone: upright, the text is above the hinge and the tools below it"() {
    // Safari's bar is 84 px high on an upright Duo, and 132 px with a row of tabs.
    const p = await open({
      init: () => {
        delete HTMLTextAreaElement.prototype.createValueRange;
        window.bar = 84;
        Object.defineProperty(window, "outerHeight", { get: () => innerHeight + window.bar });
      },
      context: { viewport: { width: 669, height: 867 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2 },
    });
    const box = (sel) => p.evaluate((s) => document.querySelector(s).getBoundingClientRect().toJSON(), sel);
    const word = await rectOf(p, await token(p, " eleven"));
    for (const [bar, height] of [[84, 867], [132, 819]]) {
      await p.evaluate((b) => void (window.bar = b), bar);
      await p.setViewportSize({ width: 669, height });
      await p.waitForTimeout(300);
      const hinge = (height + bar) / 2 - bar;
      const close = (a, what) => assert.ok(Math.abs(a - hinge) <= 1, `${what} at the hinge (${hinge}): ${a}`);
      close((await box("main")).bottom, "the page ends");
      assert.ok((await box("footer")).top >= hinge - 1 && (await box("aside")).bottom <= height, "the tools fit below it");
      await p.touchscreen.tap(word.x + word.width / 2, word.y + word.height / 2);
      await p.locator("[data-inspector]").waitFor();
      close((await box("[data-inspector]")).top, "the inspector starts");
      if (bar === 84) await p.screenshot({ path: path.join(out, "duo-upright.png") });
      await p.evaluate(() => window.weft.closeInspector());
    }
    return p;
  },

  async "small phones: upright or on their side, the text has room and every key is on the screen"() {
    let last;
    for (const [width, height] of [[844, 390], [932, 430], [320, 568], [375, 667]]) {
      if (last) await last.context().close();
      const p = (last = await open({ init: noOpaqueRange, context: { viewport: { width, height }, hasTouch: true, isMobile: true } }));
      const seen = await p.evaluate(() => ({
        text: document.querySelector("[data-canvas]").getBoundingClientRect().height / innerHeight,
        covered: !!document.querySelector("aside") && document.querySelector("aside").getBoundingClientRect().left < document.querySelector("main").getBoundingClientRect().right,
        off: [...document.querySelectorAll("header *, footer *")].filter((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && !e.closest(".sr-only") && (r.right > innerWidth + 1 || r.left < -1 || r.bottom > innerHeight + 1); }).map((e) => e.textContent || e.tagName),
      }));
      assert.ok(seen.text > 0.55, `${width}x${height}: the text has ${Math.round(seen.text * 100)}% of the height`);
      assert.equal(seen.covered, false, `${width}x${height}: the rail does not start out over the text`);
      assert.deepEqual(seen.off, [], `${width}x${height}: off the screen`);
    }
    return last;
  },

  async "work survives a reload, and exports round-trip"() {
    const p = await open();
    const t = await token(p, " tide").then((x) => x ?? token(p, " island"));
    await p.evaluate((i) => window.weft.splice(window.weft.get().loom.activeId, i, window.weft.active.spans[i].topK.find((c) => c.token !== window.weft.active.spans[i].text)), t.index);
    await idle(p);
    await p.waitForFunction(() => window.weft.get().saved === "saved");
    const loom = await p.evaluate(() => JSON.stringify(window.weft.get().loom));
    await p.reload();
    await p.waitForSelector(".weft-surface");
    assert.deepEqual(JSON.parse(await p.evaluate(() => JSON.stringify(window.weft.get().loom))), JSON.parse(loom));

    const run = async (name) => {
      await p.keyboard.press(`${mod}+k`);
      await p.keyboard.type(name);
      const [d] = await Promise.all([p.waitForEvent("download"), p.keyboard.press("Enter")]);
      const file = path.join(out, d.suggestedFilename());
      await d.saveAs(file);
      return file;
    };
    const json = await run("Export .loom");
    await p.evaluate(() => window.weft.newLoom());
    assert.equal((await state(p)).nodes, 1);
    await p.evaluate((s) => window.weft.importFile(new File([s], "x.loom.json")), fs.readFileSync(json, "utf8"));
    await p.waitForFunction(() => Object.keys(window.weft.get().loom.nodes).length === 8);
    assert.deepEqual(JSON.parse(await p.evaluate(() => JSON.stringify(window.weft.get().loom))), JSON.parse(loom));

    const html = await run("HTML viewer");
    const v = await open({ url: `file://${html}`, wait: "pre" });
    const requests = [];
    v.on("request", (r) => requests.push(r.url()));
    assert.equal(await v.evaluate(() => document.querySelector("pre").childElementCount), 0);
    assert.equal(await v.evaluate(() => document.querySelector("pre").textContent), (await state(p)).text);
    assert.ok((await v.evaluate(() => CSS.highlights.size)) > 10);
    await v.click('[data-set="fork"]');
    assert.equal(await v.evaluate(() => document.documentElement.dataset.lens), "fork");
    const at = await v.evaluate(() => { const r = new Range(); const n = document.querySelector("pre").firstChild; const i = n.data.indexOf("patient"); r.setStart(n, i); r.setEnd(n, i + 7); return r.getBoundingClientRect().toJSON(); });
    await v.mouse.move(at.x + 20, at.y + 8);
    assert.match(await v.textContent("#tip"), /patient/);
    await v.screenshot({ path: path.join(out, "export.png") });
    assert.deepEqual(v.errors, []);
    assert.deepEqual(requests, []);
    return p;
  },

  async "odd input: CRLF, emoji, CJK and an empty document"() {
    const p = await open();
    await p.evaluate(() => window.weft.newLoom());
    await p.focus(".weft-surface");
    await p.evaluate(() => document.execCommand("insertText", false, "a\r\nb \u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u4f60\u597d"));
    const s = await state(p);
    assert.equal(s.text, "a\nb \u{1F468}\u200D\u{1F469}\u200D\u{1F467} \u4f60\u597d");
    assert.equal(await surfaceText(p), s.text);
    await p.keyboard.press(`${mod}+Enter`);
    await p.waitForFunction(() => window.weft.active.spans.length > 8);
    await p.evaluate(() => window.weft.stopAll());
    await p.keyboard.press(`${mod}+Shift+r`);
    await p.waitForFunction(() => window.weft.active.scoredUntilOffset === window.weft.active.text.length && !window.weft.get().scoring);
    assert.equal(await p.evaluate(() => window.weft.active.spans.every((x) => window.weft.active.text.slice(x.start, x.end) === x.text)), true);
    assert.deepEqual((await roundTrip(p)).wrong, []);
    await p.keyboard.press(`${mod}+a`);
    await p.keyboard.press("Backspace");
    assert.equal((await state(p)).text, "");
    await p.keyboard.press(`${mod}+Enter`);
    await p.waitForFunction(() => window.weft.active.spans.length > 3);
    await p.evaluate(() => window.weft.stopAll());
    return p;
  },

  async "compare view and rail"() {
    const p = await open();
    const at = await p.evaluate(() => {
      const el = document.querySelectorAll("[data-node]")[2];
      const q = el.getPointAtLength(el.getTotalLength() * 0.8);
      const m = el.getScreenCTM();
      return { x: q.x * m.a + m.e, y: q.y * m.d + m.f };
    });
    await p.keyboard.down("Shift");
    await p.mouse.click(at.x, at.y);
    await p.keyboard.up("Shift");
    await p.waitForSelector("dialog[aria-label='Compare branches']");
    const chart = await p.locator("dialog svg[role=img]").boundingBox();
    await p.mouse.move(chart.x + chart.width * 0.3, chart.y + 50);
    await p.screenshot({ path: path.join(out, "compare.png") });
    await p.keyboard.press("Escape");
    await p.waitForSelector("dialog", { state: "detached" });
    return p;
  },
};

const perf = async () => {
  const p = await open();
  const results = [];
  for (const engine of ["auto", "codemirror"]) {
    await p.evaluate((e) => window.weft.settings({ engine: e }), engine);
    await p.waitForSelector(engine === "auto" ? "textarea.weft-surface" : ".weft-surface-cm");
    await p.waitForTimeout(200);
    await p.evaluate(() => window.weft.openPanel("settings"));
    await p.click('[data-testid="benchmark"]');
    await p.waitForFunction((n) => document.querySelectorAll('[data-testid="benchmark-results"] thead th').length === 2 && !document.querySelector('[data-testid="benchmark"]').disabled && n >= 0, results.length, { timeout: 60000 });
    results.push(await p.locator('[data-testid="benchmark-results"]').innerText());
    await p.keyboard.press("Escape");
    assert.equal(await surfaceText(p), (await state(p)).text, "the document comes back after a benchmark");
  }
  console.log(results.join("\n").replace(/^/gm, "    "));
  const num = (label) => Number(new RegExp(`${label}\\s+([\\d.]+)`).exec(results[0])[1]);
  assert.ok(num("Threshold change") < 16, "re-bucketing plus setHighlights must stay under 16 ms");
  assert.ok(num("Lens switch") < 5, "a lens switch must stay under 5 ms");
  assert.ok(num("Find a token") < 100, "lookup must stay under 0.1 ms");
  assert.equal(num("DOM nodes in editor"), 0);
  return p;
};

const filter = process.argv[2]?.toLowerCase() ?? "";
let failed = 0;
const report = async (name, fn) => {
  const t = performance.now();
  try {
    const p = await fn();
    assert.deepEqual(p.errors, [], "console errors");
    await p.context().close();
    console.log(`ok    ${name} (${Math.round(performance.now() - t)} ms)`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${String(e.message ?? e).split("\n").slice(0, 14).join("\n      ")}`);
  }
};
const queue = Object.entries(scenarios).filter(([n]) => n.toLowerCase().includes(filter));
await Promise.all(Array.from({ length: 6 }, async () => { for (let s; (s = queue.shift()); ) await report(...s); }));
if (!filter || "performance".includes(filter)) await report("performance with 10,000 tokens", perf);
await browser.close();
await server?.close();
console.log(failed ? `\n${failed} failed` : "\nAll browser checks passed");
process.exit(failed ? 1 : 0);
