import { highlightCss, themeCss } from "../engine/highlightCss";
import { allLayers, type Lens, type Thresholds } from "./lenses";
import type { LoomNode } from "./types";

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
/** JSON that is safe inside a <script>: no "</script>", no "<!--", no JS line separators. */
const inline = (v: unknown) => JSON.stringify(v).replace(/</g, "\\u003c").replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");

// Runs in the exported file. Plain ES2020, no dependencies.
const VIEWER = `
const D=JSON.parse(document.getElementById("d").textContent),pre=document.getElementById("t"),tip=document.getElementById("tip"),root=document.documentElement;
pre.textContent=D.text;const node=pre.firstChild;
if(node&&window.Highlight&&CSS.highlights){for(const [name,r] of D.layers){const h=new Highlight();for(let i=0;i<r.length;i+=2){const x=new Range();x.setStart(node,r[i]);x.setEnd(node,r[i+1]);h.add(x)}CSS.highlights.set(name,h)}}
else document.getElementById("old").hidden=false;
const lens=b=>{root.dataset.lens=b;for(const x of document.querySelectorAll("[data-set]"))x.setAttribute("aria-pressed",x.dataset.set===b)};
for(const b of document.querySelectorAll("[data-set]"))b.onclick=()=>lens(b.dataset.set);lens(root.dataset.lens);
document.getElementById("theme").onclick=()=>root.dataset.theme=root.dataset.theme==="dark"?"light":"dark";
if(matchMedia("(prefers-color-scheme: dark)").matches)root.dataset.theme="dark";
const vis=t=>t.replaceAll(" ","\\u00b7").replaceAll("\\n","\\u21b5"),pc=l=>(Math.exp(l)*100).toFixed(1)+"%";
const at=o=>{let a=0,b=D.spans.length-1;while(a<=b){const m=(a+b)>>1,s=D.spans[m];if(o<s[0])b=m-1;else if(o>=s[1])a=m+1;else return s}return null};
const row=(c,l,r)=>{const d=document.createElement("div");d.className=c;const p=document.createElement("span"),q=document.createElement("span");p.textContent=l;q.textContent=r;d.append(p,q);return d};
let cur=null;const hide=()=>{tip.hidden=true;cur=null;CSS.highlights&&CSS.highlights.delete("weft-active-token")};
const show=(x,y)=>{let n,o;if(document.caretPositionFromPoint){const c=document.caretPositionFromPoint(x,y);if(!c)return hide();n=c.offsetNode;o=c.offset}else if(document.caretRangeFromPoint){const c=document.caretRangeFromPoint(x,y);if(!c)return hide();n=c.startContainer;o=c.startOffset}
if(n!==node)return hide();const r=new Range();let s=null,box;for(const k of [o,o-1]){const c=at(k);if(!c)continue;r.setStart(node,c[0]);r.setEnd(node,c[1]);box=[...r.getClientRects()].find(b=>x>=b.left&&x<=b.right&&y>=b.top-3&&y<=b.bottom+3);if(box){s=c;break}}
if(!s)return hide();if(s===cur)return;cur=s;if(window.Highlight&&CSS.highlights)CSS.highlights.set("weft-active-token",new Highlight(r));
tip.replaceChildren(row("h",vis(D.text.slice(s[0],s[1])),(s[5]?"\\u2264 ":"")+pc(s[2])),row("m","entropy "+(s[4]>.001?"\\u2265 ":"")+s[3].toFixed(2)+" nats","logprob "+s[2].toFixed(2)),...s[6].map(c=>row(c[0]===D.text.slice(s[0],s[1])?"c on":"c",vis(c[0]),pc(c[1]))));
tip.hidden=false;const w=tip.offsetWidth,h=tip.offsetHeight;tip.style.left=Math.max(8,Math.min(innerWidth-w-8,box.left))+"px";tip.style.top=(box.bottom+h+12>innerHeight&&box.top>h+12?box.top-h-8:box.bottom+8)+"px"};
pre.addEventListener("mousemove",e=>show(e.clientX,e.clientY));pre.addEventListener("click",e=>show(e.clientX,e.clientY));pre.addEventListener("mouseleave",hide);addEventListener("scroll",hide,{passive:true});
`;

/** A single self-contained HTML file showing one branch, with working lenses and token tooltips. */
export function exportHtml(title: string, node: LoomNode, thresholds: Thresholds, lens: Lens): string {
  const layers = allLayers(node, thresholds).map((l) => [l.name, l.ranges.flatMap((r) => [r.start, r.end])]);
  const r3 = (x: number) => Math.round(x * 1000) / 1000;
  const spans = node.spans.map((s) => [s.start, s.end, r3(s.chosenLogprob), r3(s.entropy), r3(s.residual), s.chosenIsBound ? 1 : 0, s.topK.slice(0, 10).map((c) => [c.token, r3(c.logprob)])]);
  const button = (id: Lens, label: string) => `<button data-set="${id}">${label}</button>`;
  return `<!doctype html>
<html lang="en" data-theme="light" data-lens="${lens}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)}</title>
<style>
${themeCss()}
${highlightCss(["highlight"])}
body{margin:0;background:var(--canvas);color:var(--ink);font:13px/1.5 -apple-system,"Segoe UI",system-ui,sans-serif}
header{position:sticky;top:0;display:flex;flex-wrap:wrap;gap:4px 16px;align-items:center;padding:10px 20px;background:var(--canvas);border-bottom:1px solid var(--line)}
h1{font-size:14px;font-weight:600;margin:0}
nav{display:flex;gap:2px}
button{font:inherit;border:0;border-radius:6px;padding:4px 10px;background:none;color:var(--ink-2);cursor:pointer}
button:hover{background:var(--hover)}button[aria-pressed=true]{background:var(--accent-wash);color:var(--accent)}
pre{margin:0 auto;padding:48px 24px 30vh;max-width:74ch;font:18px/1.75 "Avenir Next","Segoe UI",system-ui,sans-serif;white-space:pre-wrap;overflow-wrap:break-word;font-variant-ligatures:none}
#tip{position:fixed;width:230px;box-sizing:border-box;padding:10px 12px;border:1px solid var(--line);border-radius:8px;background:var(--raised);box-shadow:var(--shadow);pointer-events:none;font-variant-numeric:tabular-nums}
#tip div{display:flex;justify-content:space-between;gap:12px}#tip span:first-child{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.h{font-weight:600;font-size:14px}.m{color:var(--ink-3);font-size:12px;margin-bottom:6px}.c{color:var(--ink-2)}.c.on{color:var(--accent);font-weight:600}
footer{margin-left:auto;color:var(--ink-3)}#old{padding:8px 20px;color:var(--ink-2);background:var(--chrome)}
</style>
</head>
<body>
<header><h1>${esc(title)}</h1><nav>${button("surprise", "Surprise")}${button("fork", "Fork-Finder")}${button("provenance", "Provenance")}${button("clean", "Clean")}</nav><button id="theme">Light / dark</button><footer>${esc(node.meta.model)}, ${node.spans.length} scored tokens</footer></header>
<div id="old" hidden>This browser cannot draw the lenses (no CSS Custom Highlight API). Token details still work on hover.</div>
<pre id="t"></pre>
<div id="tip" hidden></div>
<script type="application/json" id="d">${inline({ text: node.text, spans, layers })}</script>
<script>${VIEWER}</script>
</body>
</html>`;
}
