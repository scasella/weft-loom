import type { Loom } from "./types";

/*
 * One IndexedDB record per node, so autosaving a large DAG writes only the nodes
 * that changed (nodes are immutable, so identity tells us which).
 */
const DB = "weft";
const NODES = "nodes";
const META = "meta";

function open(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB, 1);
    req.onupgradeneeded = () => {
      req.result.createObjectStore(NODES);
      req.result.createObjectStore(META);
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error);
  });

let saved: Loom | null = null;
let dbp: Promise<IDBDatabase> | null = null;
const db = () => (dbp ??= open());

export async function saveLoom(loom: Loom): Promise<void> {
  if (saved === loom) return;
  const tx = (await db()).transaction([NODES, META], "readwrite");
  const nodes = tx.objectStore(NODES);
  const prev = saved && saved.id === loom.id ? saved : null;
  if (!prev) nodes.clear();
  for (const [id, n] of Object.entries(loom.nodes)) if (prev?.nodes[id] !== n) nodes.put(n, id);
  if (prev) for (const id of Object.keys(prev.nodes)) if (!loom.nodes[id]) nodes.delete(id);
  const { nodes: _n, ...head } = loom;
  tx.objectStore(META).put(head, "active");
  await done(tx);
  saved = loom;
}

export async function loadLoom(): Promise<Loom | null> {
  const tx = (await db()).transaction([NODES, META], "readonly");
  const get = <T>(r: IDBRequest<T>) =>
    new Promise<T>((resolve, reject) => {
      r.onsuccess = () => resolve(r.result);
      r.onerror = () => reject(r.error);
    });
  const [head, list] = await Promise.all([get(tx.objectStore(META).get("active")), get(tx.objectStore(NODES).getAll())]);
  if (!head) return null;
  const nodes = Object.fromEntries((list as Loom["nodes"][string][]).map((n) => [n.id, n]));
  if (!nodes[head.rootId] || !nodes[head.activeId]) return null;
  saved = { ...head, nodes };
  return saved;
}
