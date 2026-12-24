import { countSpansEndingBy } from "./spans";
import type { Loom } from "./types";

/*
 * The rail draws each branch as a vertical thread. Vertical position is character
 * offset, so a fork sits exactly where the texts part and thread length is text length.
 */
export interface Thread {
  id: string;
  parentId: string | null;
  lane: number;
  parentLane: number;
  /** character offsets where the thread starts and ends */
  from: number;
  to: number;
  /** mean entropy over consecutive stretches; null where unscored */
  bins: { from: number; to: number; entropy: number | null }[];
}

export function layoutThreads(loom: Loom, pad: number, binCount = 18): { threads: Thread[]; lanes: number; extent: number } {
  const threads: Thread[] = [];
  const lanes: { from: number; to: number }[][] = [];
  let extent = 1;

  const place = (id: string, parentLane: number) => {
    const n = loom.nodes[id];
    const from = n.forkCharOffset ?? 0;
    const to = Math.max(n.text.length, from + pad);
    let lane = parentLane + (n.parentId === null ? 0 : 1);
    while (lanes[lane]?.some((r) => from < r.to + pad && to > r.from - pad)) lane++;
    (lanes[lane] ??= []).push({ from, to });
    extent = Math.max(extent, to);

    const own = n.spans.slice(countSpansEndingBy(n.spans, from));
    const step = Math.max(1, (to - from) / binCount);
    const bins: Thread["bins"] = [];
    let i = 0;
    for (let at = from; at < to - 0.5; at += step) {
      let sum = 0;
      let k = 0;
      while (i < own.length && own[i].start < at + step) {
        sum += own[i++].entropy;
        k++;
      }
      bins.push({ from: at, to: Math.min(to, at + step), entropy: k ? sum / k : null });
    }
    threads.push({ id, parentId: n.parentId, lane, parentLane, from, to, bins });
    // Later forks take the inner lanes, so connectors do not cross other threads.
    const kids = [...n.childrenIds].sort((a, b) => (loom.nodes[b].forkCharOffset ?? 0) - (loom.nodes[a].forkCharOffset ?? 0) || loom.nodes[a].createdAt - loom.nodes[b].createdAt);
    for (const c of kids) place(c, lane);
  };
  place(loom.rootId, 0);
  return { threads, lanes: lanes.length, extent };
}

export const heatStep = (entropy: number | null): number | null => (entropy === null ? null : Math.min(4, Math.floor(entropy / 0.55)));
