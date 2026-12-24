// What a build costs, against another one: download, time to the first picture, and the time the graphics card needs for a frame.
//   node studio/speed.mjs <built folder> <built folder> [...]
// Each frame is written down as the page draws it and then drawn again many times over; the cost of one is the slope, so
// the fixed cost of waiting for the card falls out. The builds take turns, so a busy moment hits them all.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import zlib from "node:zlib";
import { chromium } from "playwright-core";

const TYPES = { ".html": "text/html", ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".webp": "image/webp", ".png": "image/png", ".wasm": "application/wasm" };
const SIZES = { open: { width: 951, height: 585 }, closed: { width: 382, height: 580 } };
const median = (a) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)];
const builds = await Promise.all(process.argv.slice(2).map(async (dir) => {
  const got = new Map();
  const s = http.createServer((q, r) => {
    let f = path.join(dir, decodeURIComponent(q.url.split("?")[0]));
    if (f.endsWith("/")) f += "index.html";
    if (!fs.existsSync(f)) return r.writeHead(404).end();
    const b = zlib.gzipSync(fs.readFileSync(f));
    got.set(path.basename(f), b.length);
    r.writeHead(200, { "content-type": TYPES[path.extname(f)] ?? "application/octet-stream", "content-encoding": "gzip", "cache-control": "no-store" }).end(b);
  });
  await new Promise((k) => s.listen(0, "127.0.0.1", k));
  return { dir, s, got, url: `http://127.0.0.1:${s.address().port}/`, load: [], frame: {}, light: {} };
}));
const browser = await chromium.launch({ channel: "chrome" });

/** Notes every call of the last whole frame, and when the first one was on the page */
const watch = () => {
  delete HTMLTextAreaElement.prototype.createValueRange;
  const P = WebGL2RenderingContext.prototype;
  let log = null;
  for (const k of Object.getOwnPropertyNames(P)) {
    const d = Object.getOwnPropertyDescriptor(P, k);
    if (typeof d.value !== "function" || /^(get|create|is|shader|compile|link|attach|delete|check)/.test(k)) continue;
    P[k] = function (...a) {
      if (!window.__replaying) {
        if (k === "bindFramebuffer" && a[1] && this.drawingBufferWidth > 1) log = [];
        log?.push([k, a]);
        if (k === "bindVertexArray" && !a[0] && log?.some((c) => c[0] === "bindFramebuffer" && !c[1][1]) && log.some((c) => c[0] === "drawArraysInstanced")) {
          window.__frame = { gl: this, calls: log };
          window.__first ??= performance.now();
          log = null;
        }
      }
      return d.value.apply(this, a);
    };
  }
};
const cost = (onlyLight) => {
  const { gl, calls } = window.__frame;
  window.__replaying = true;
  const from = onlyLight ? calls.findIndex((c) => c[0] === "bindFramebuffer" && !c[1][1]) : 0;
  const run = calls.slice(from);
  const one = new Uint8Array(4);
  const time = (n) => { const t = performance.now(); for (let i = 0; i < n; i++) for (const [k, a] of run) gl[k](...a); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, one); return performance.now() - t; };
  time(20);
  const s = [];
  for (let i = 0; i < 5; i++) { const a = time(10); s.push((time(50) - a) / 40); }
  window.__replaying = false;
  return s.sort((a, b) => a - b)[2];
};
async function page(b, size, theme, slow) {
  const c = await browser.newContext({ viewport: SIZES[size], deviceScaleFactor: 3, hasTouch: true, isMobile: true, colorScheme: theme });
  const p = await c.newPage();
  await p.addInitScript(watch);
  if (slow) await (await c.newCDPSession(p)).send("Emulation.setCPUThrottlingRate", { rate: 4 });
  await p.goto(b.url);
  await p.waitForFunction(() => window.__first);
  return { c, p };
}
for (let i = 0; i < 7; i++) for (const b of builds) { const { c, p } = await page(b, "open", "dark", true); if (i) b.load.push(await p.evaluate(() => window.__first)); await c.close(); }
for (let i = 0; i < 3; i++) for (const size of ["open", "closed"]) for (const b of builds) {
  const { c, p } = await page(b, size, "dark", false);
  await p.waitForTimeout(900);
  (b.frame[size] ??= []).push(await p.evaluate(cost, false));
  (b.light[size] ??= []).push(await p.evaluate(cost, true));
  await c.close();
}
for (const b of builds) {
  const kb = [...b.got.values()].reduce((x, y) => x + y, 0) / 1024;
  const f = (o) => Object.entries(o).map(([k, v]) => `${k} ${median(v).toFixed(2)}`).join(", ");
  console.log(`${b.dir}\n  download ${kb.toFixed(1)} KB in ${b.got.size} files; first picture ${Math.round(median(b.load))} ms (${Math.round(Math.min(...b.load))} to ${Math.round(Math.max(...b.load))}) with the processor slowed 4 times\n  graphics, ms a frame: whole ${f(b.frame)}; light alone ${f(b.light)}`);
  b.s.close();
}
await browser.close();
