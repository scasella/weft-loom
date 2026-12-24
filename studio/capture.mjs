// Writes down a page of Weft as the browser has laid it out, so that Blender can build the same page as real objects:
// every raised word as it is handed to the graphics card, every control, the branch rail, and the letters as a picture.
//   node studio/capture.mjs <out folder> [url] [page|sheet|moments]
// "sheet" lays one of every part out on a single page instead. It needs the source, so it does not work with a built copy.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(process.argv[2] ?? path.join(root, "studio/out"));
fs.mkdirSync(out, { recursive: true });
const given = process.argv.slice(3).find((a) => a.startsWith("http"));
const what = process.argv.slice(3).filter((a) => !a.startsWith("http"));
const server = given ? null : await createServer({ root, logLevel: "error", server: { port: 5299, strictPort: false } });
await server?.listen();
const url = given ?? server.resolvedUrls.local[0];
const browser = await chromium.launch({ channel: "chrome" });

/** The page of an iPhone Duo in Safari, in CSS px */
export const SIZES = { open: { width: 951, height: 585 }, closed: { width: 382, height: 580 }, sheet: { width: 951, height: 585 } };

const describe = () => {
  const spans = window.weft.active.spans;
  const r2 = (n) => Math.round(n * 100) / 100;
  const box = (el, inset = 0) => { const b = el.getBoundingClientRect(); return { x: r2(b.x + inset), y: r2(b.y + inset), w: r2(b.width - 2 * inset), h: r2(b.height - 2 * inset) }; };
  const seen = (el) => { const b = el.getBoundingClientRect(); return b.width > 0 && b.height > 0 && b.bottom > 0 && b.top < innerHeight && b.right > 0 && b.left < innerWidth && getComputedStyle(el).visibility !== "hidden"; };
  const all = (q) => [...document.querySelectorAll(q)].filter(seen);
  const canvas = document.querySelector(".weft-relief canvas").getBoundingClientRect();
  const { sun } = window.__tiles;
  const data = window.__sheet ?? window.__tiles.data;
  const tiles = [];
  for (let i = 0; i < data.length; i += 12) tiles.push({ x: r2(data[i] + canvas.x), y: r2(data[i + 1] + canvas.y), w: r2(data[i + 2]), h: r2(data[i + 3]), z: r2(data[i + 4]), r: r2(data[i + 5]), tint: data[i + 6], side: data[i + 7], colour: [...data.slice(i + 8, i + 11)] });
  const things = [];
  const add = (kind, el, more = {}, inset = 0) => things.push({ kind, ...box(el, inset), off: +getComputedStyle(el).opacity < 1 || undefined, down: (el.classList.contains("key") && el.getAttribute("aria-pressed") === "true") || undefined, ...more });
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
      const what = { "var(--cord-dim)": "cord", "#1f3fae": "live", "var(--clay)": "knot" }[stroke];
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
  const sheet = document.querySelector("[data-sheet]");
  if (sheet) return { words: [], w: innerWidth, h: innerHeight, sheet: true, pane: { x: 0, y: 0, w: innerWidth, h: innerHeight }, sun, tiles, things, rail };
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

/** One of every part, in the app's own styles and drawn by its own renderer */
const sheet = async () => {
  const [{ ReliefRenderer, PALETTES }, { outlines, surpriseHeight }] = await Promise.all([import("/src/relief/renderer.ts"), import("/src/relief/tiles.ts")]);
  const dark = document.documentElement.dataset.theme === "dark" || matchMedia("(prefers-color-scheme: dark)").matches;
  const rail = document.querySelector('svg[role="tree"]').cloneNode(true);
  document.querySelector('svg[role="tree"]').removeAttribute("role");
  document.querySelector("#root").style.visibility = "hidden";
  document.querySelector(".weft-relief")?.remove();
  const el = document.createElement("div");
  el.dataset.sheet = "";
  el.style.cssText = "position:absolute;inset:0;isolation:isolate";
  const at = (x, y, html, more = "") => `<div style="position:absolute;left:${x}px;top:${y}px;display:flex;align-items:center;gap:14px;${more}">${html}</div>`;
  const words = [["expected", 0.4], ["and", 1.5], ["keeper", 2.6], ["waited", 4], ["eleven", 5.6], ["patient", 7.2], ["lower", 9.2]];
  const run = [["It", 3], ["seemed", 5], ["to", 0.6], ["hum", 8], ["voice", 4.4]];
  const kinds = [["fork", "fork"], ["yours", "human"], ["override", "override"], ["splice", "splice"], ["chosen", "active"]];
  const text = (list, y, gap) => `<div data-row style="position:absolute;left:30px;top:${y}px;font:20px/40px var(--text-font);white-space:pre">${list.map(([w, n]) => `<span data-n="${n}">${w}</span>`).join(gap)}</div>`;
  const icon = '<svg width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" stroke-width="1.6"><rect x="2.5" y="3" width="13" height="12"/><path d="M11 3v12"/></svg>';
  el.innerHTML = [
    text(words, 22, "     "), text(run, 78, " "), text(kinds, 134, "    "),
    at(30, 208, '<button class="key">Tilt page</button><button class="key" aria-pressed="true">Pressed</button><button class="key" disabled>Compare</button><button class="key clay">Continue</button><button class="btn btn-sunk" aria-pressed="true">' + icon + "</button>"),
    at(30, 276, '<div class="trough" style="display:flex"><button class="trough-key" aria-pressed="true">Surprise</button><button class="trough-key">Fork-Finder</button><button class="trough-key">Clean</button></div><button class="btn"><span class="toggle"></span></button><button class="btn" aria-pressed="true"><span class="toggle"></span></button>'),
    at(30, 344, '<input type="range" style="width:150px;--fill:30%" value="30"><input type="range" style="width:110px;--fill:80%" value="80"><span style="display:flex;gap:4px">' + [0, 1, 2, 3, 4, 5, 6, 7].map((i) => `<span class="cube" style="--h:${i}"></span>`).join("") + "</span>"),
    at(30, 408, '<input class="field" style="width:190px" value="local-model"><span class="chip">you wrote</span><span class="chip">spliced</span>'),
    at(30, 474, '<span class="bar" style="width:150px"></span><span class="bar" data-fork style="width:96px"></span><span class="bar" style="width:40px"></span>'),
  ].join("");
  document.body.append(el);
  rail.style.cssText = "position:absolute;left:560px;top:120px";
  el.append(rail);
  const box = document.createElement("div");
  box.className = "weft-relief";
  el.prepend(box);
  const r = new ReliefRenderer();
  box.append(r.canvas);
  r.resize(951, 190, 2);
  const shapes = [...el.querySelectorAll("[data-row]")].flatMap((row) => {
    const spans = [...row.children].filter((s) => isNaN(+s.dataset.n) || +s.dataset.n >= 1.2);
    const boxes = spans.map((s) => { const b = s.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height }; });
    return outlines(boxes, 20).map((b, i) => { const n = spans[i].dataset.n; return { ...b, z: isNaN(+n) ? 18 : surpriseHeight(+n) * 20, side: isNaN(+n) ? n : "surprise", tint: n === "active" ? 1 : 0 }; });
  });
  r.draw(shapes, PALETTES[dark ? "dark" : "light"], 4.4);
  window.__sheet = window.__tiles.data;
};

if (what.includes("sheet")) await Promise.all(["dark", "light"].map((theme) => capture(`sheet-${theme}`, { size: "sheet", theme, act: sheet })));
// What the page turns into: another branch, another lens. motion.py moves between these and the page itself.
if (what.includes("moments")) await Promise.all([
  capture("branch-dark", { size: "open", theme: "dark", act: () => {
    const { loom } = window.weft.state, here = loom.nodes[loom.activeId].text;
    const shared = (n) => { let i = 0; while (i < here.length && here[i] === n.text[i]) i++; return i; };
    // The branch that leaves this one first, so that most of what is in view changes
    const [next] = Object.values(loom.nodes).filter((n) => n.id !== loom.activeId && n.text.length > 200).sort((a, b) => shared(a) - shared(b));
    window.weft.activate(next.id);
    // What both branches share stays where it is. The app itself scrolls to the end of the shorter one.
    setTimeout(() => (window.weft.surface.scroller.scrollTop = 0), 250);
  } }),
  ...["Provenance", "Fork-Finder"].map((lens) => capture(`${lens.toLowerCase()}-dark`, { size: "open", theme: "dark", act: `[...document.querySelectorAll(".trough-key")].find((b) => b.textContent.trim() === "${lens}").click()` })),
]);
if (!what.length || what.includes("page")) await Promise.all(["dark", "light"].flatMap((theme) => ["open", "closed"].map((size) => capture(`${size}-${theme}`, { size, theme }))));
await browser.close();
await server?.close();
