// Writes down a page of Weft as the browser has laid it out, so that Blender can build the same page as real objects:
// every raised word as it is handed to the graphics card, every control, the branch rail, and the letters as a picture.
//   node studio/capture.mjs <out folder> [url]
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(process.argv[2] ?? path.join(root, "studio/out"));
fs.mkdirSync(out, { recursive: true });
const server = process.argv[3] ? null : await createServer({ root, logLevel: "error", server: { port: 5299, strictPort: false } });
await server?.listen();
const url = process.argv[3] ?? server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: "chrome" });

/** The page of an iPhone Duo in Safari, in CSS px */
export const SIZES = { open: { width: 951, height: 585 }, closed: { width: 382, height: 580 } };

const describe = () => {
  const spans = window.weft.active.spans;
  const r2 = (n) => Math.round(n * 100) / 100;
  const box = (el, inset = 0) => { const b = el.getBoundingClientRect(); return { x: r2(b.x + inset), y: r2(b.y + inset), w: r2(b.width - 2 * inset), h: r2(b.height - 2 * inset) }; };
  const seen = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < innerWidth && getComputedStyle(el).visibility !== "hidden"; };
  const all = (q) => [...document.querySelectorAll(q)].filter(seen);
  const canvas = document.querySelector(".weft-relief canvas").getBoundingClientRect();
  const { data, sun } = window.__tiles;
  const tiles = [];
  for (let i = 0; i < data.length; i += 12) tiles.push({ x: r2(data[i] + canvas.x), y: r2(data[i + 1] + canvas.y), w: r2(data[i + 2]), h: r2(data[i + 3]), z: r2(data[i + 4]), r: r2(data[i + 5]), tint: data[i + 6], side: data[i + 7], colour: [...data.slice(i + 8, i + 11)] });
  const things = [];
  const add = (kind, el, more = {}, inset = 0) => things.push({ kind, ...box(el, inset), off: +getComputedStyle(el).opacity < 1 || undefined, ...more });
  all(".trough").forEach((el) => add("trough", el));
  all('.trough-key[aria-pressed="true"]').forEach((el) => add("key", el, {}, 4));
  all('.btn-sunk[aria-pressed="true"]').forEach((el) => add("trough", el));
  all(".key").forEach((el) => add(el.classList.contains("clay") ? "clay" : "key", el));
  all(".toggle").forEach((el) => add("switch", el, { on: el.parentElement.getAttribute("aria-pressed") === "true" }));
  all('input[type="range"]').forEach((el) => add("slider", el, { fill: parseFloat(el.style.getPropertyValue("--fill")) / 100 }));
  all(".cube").forEach((el) => add("cube", el, { step: +el.style.getPropertyValue("--h") }));
  all(".chip").forEach((el) => add("chip", el));
  all(".field").forEach((el) => add("field", el));
  all(".bar").forEach((el) => add("bar", el, { fork: el.hasAttribute("data-fork") }));
  all(".pop").forEach((el) => add("card", el));
  const rail = [];
  const svg = document.querySelector('svg[role="tree"]');
  if (svg && seen(svg)) {
    const view = svg.getBoundingClientRect();
    for (const p of svg.querySelectorAll("path")) {
      const stroke = p.getAttribute("stroke") ?? "";
      const what = { "var(--cord)": "cord", "#2f5cf0": "live", "var(--knot)": "knot" }[stroke];
      if (!what) continue;
      const m = p.getScreenCTM();
      const long = p.getTotalLength();
      const n = Math.max(2, Math.ceil(long / 3));
      rail.push({ what, wide: r2(p.getAttribute("stroke-width") * m.a), points: Array.from({ length: n + 1 }, (_, i) => { const q = p.getPointAtLength((long * i) / n).matrixTransform(m); return [r2(q.x), r2(q.y)]; }) });
    }
    for (const c of svg.querySelectorAll('circle[fill^="url"]')) {
      const b = c.getBoundingClientRect();
      rail.push({ what: "peg", on: c.getAttribute("fill").includes("-on"), x: r2(b.x + b.width / 2), y: r2(b.y + b.height / 2), r: r2(b.width / 2) });
    }
    rail.push({ what: "view", x: view.x, y: view.y, w: view.width, h: view.height });
  }
  /** Where every word lies, and how surprising it was */
  const words = spans.flatMap((s) => { const a = s.start + (s.text.length - s.text.trimStart().length); const q = window.weft.surface.getRectForRange(a, s.end); return q && s.text.trim() ? [{ text: s.text.trim(), nats: r2(-s.chosenLogprob), x: r2(q.left), y: r2(q.top), w: r2(q.width), h: r2(q.height) }] : []; });
  return { words, w: innerWidth, h: innerHeight, pane: box(document.querySelector("[data-canvas]").closest(".pane") ?? document.querySelector("[data-canvas]")), sun, tiles, things, rail };
};

const BARE = "*{color:transparent!important;-webkit-text-fill-color:transparent!important;text-decoration-color:transparent!important;caret-color:transparent!important}::placeholder{color:transparent!important}";
const LETTERS = `*,*::before,*::after{background-color:transparent!important;background-image:none!important;box-shadow:none!important;caret-color:transparent!important}
html,body{background:none!important}.weft-relief,svg[role=tree],.toggle,.cube,input[type=range],.bar{opacity:0!important}`;

export async function capture(name, { size, theme, act }) {
  const ctx = await browser.newContext({ viewport: SIZES[size], deviceScaleFactor: 2, hasTouch: true, isMobile: true, colorScheme: theme });
  const p = await ctx.newPage();
  await p.addInitScript(() => {
    delete HTMLTextAreaElement.prototype.createValueRange; // as in Safari
    window.__tiles = { data: [], sun: null };
    const G = WebGL2RenderingContext.prototype;
    const { bufferData, uniform2f, uniform1f, getUniformLocation } = G;
    const names = new WeakMap();
    G.getUniformLocation = function (q, n) { const l = getUniformLocation.call(this, q, n); if (l) names.set(l, n); return l; };
    G.bufferData = function (t, d, u) { if (u === this.DYNAMIC_DRAW && d.length) window.__tiles.data = Array.from(d); return bufferData.call(this, t, d, u); };
    G.uniform2f = function (l, x, y) { if (l && names.get(l) === "sun") window.__tiles.sun = { ...window.__tiles.sun, x, y }; return uniform2f.call(this, l, x, y); };
    G.uniform1f = function (l, x) { if (l && names.get(l) === "drop") window.__tiles.sun = { ...window.__tiles.sun, drop: x }; return uniform1f.call(this, l, x); };
  });
  await p.goto(url);
  await p.waitForFunction(() => window.weft?.active);
  await p.evaluate(() => document.fonts.ready);
  await p.waitForTimeout(700);
  if (act) await p.evaluate(act);
  await p.waitForTimeout(900);
  fs.writeFileSync(path.join(out, `${name}.json`), JSON.stringify(await p.evaluate(describe)));
  await p.screenshot({ path: path.join(out, `${name}-app.png`) });
  // The same picture without its letters: what they have to stand out from
  const bare = await p.addStyleTag({ content: BARE });
  await p.waitForTimeout(150);
  await p.screenshot({ path: path.join(out, `${name}-bare.png`) });
  await bare.evaluate((el) => el.remove());
  await p.addStyleTag({ content: LETTERS });
  await p.waitForTimeout(150);
  await p.screenshot({ path: path.join(out, `${name}-letters.png`), omitBackground: true });
  await ctx.close();
}

await Promise.all(["dark", "light"].flatMap((theme) => Object.keys(SIZES).map((size) => capture(`${size}-${theme}`, { size, theme }))));
await browser.close();
await server?.close();
