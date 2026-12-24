import { activeNode } from "../loom/dag";
import { exportHtml } from "../loom/htmlExport";
import { exportLoom } from "../loom/serialize";
import { store } from "../state/store";
import { download, fileSlug } from "./format";

export interface Command {
  id: string;
  label: string;
  /** e.g. "mod+shift+R"; matched on KeyboardEvent.code for letters and digits, so layouts and Option glyphs do not matter */
  keys?: string;
  group: "Loom" | "View" | "File";
  run: () => void;
}

export async function copyCleanText() {
  try {
    await navigator.clipboard.writeText(store.active.text);
    store.toast("Copied the active branch as plain text.");
  } catch {
    store.toast("The browser blocked clipboard access. Select all and copy instead.", "error");
  }
}

export function pickLoomFile() {
  const input = document.createElement("input");
  input.type = "file";
  input.accept = ".json,application/json";
  input.onchange = () => input.files?.[0] && void store.importFile(input.files[0]);
  input.click();
}

const saveName = () => fileSlug(store.get().loom.title);

export function compareSiblings() {
  const g = store.siblings();
  if (!g) return store.toast("Place the caret after a fork to compare its branches, or Shift-click a branch in the rail.");
  store.openDiff(store.get().loom.activeId, g.memberIds[(g.index + 1) % g.memberIds.length]);
}

export const commands: Command[] = [
  { id: "generate", label: "Continue writing / stop", keys: "mod+Enter", group: "Loom", run: () => store.generate() },
  { id: "branch", label: "New branch from caret", keys: "mod+shift+Enter", group: "Loom", run: () => store.branchFromCaret() },
  { id: "storm", label: "Fork top 3 at caret", keys: "mod+shift+F", group: "Loom", run: () => void store.forkStorm() },
  { id: "inspect", label: "Inspect token at caret", keys: "mod+I", group: "Loom", run: () => store.inspectAtCaret() },
  { id: "prev", label: "Previous sibling branch", keys: "mod+[", group: "Loom", run: () => store.cycleSibling(-1) },
  { id: "next", label: "Next sibling branch", keys: "mod+]", group: "Loom", run: () => store.cycleSibling(1) },
  { id: "rescore", label: "Rescore text", keys: "mod+shift+R", group: "Loom", run: () => void store.rescore() },
  { id: "pause", label: "Toggle auto-pause on fork", keys: "alt+P", group: "Loom", run: () => { const a = store.get().settings.autoPause; store.settings({ autoPause: { ...a, on: !a.on } }); } },
  { id: "compare", label: "Compare with next sibling", keys: "alt+C", group: "Loom", run: compareSiblings },
  { id: "stopall", label: "Stop all generation", group: "Loom", run: () => store.stopAll() },
  { id: "delete", label: "Delete active branch", group: "Loom", run: () => store.deleteBranch(store.get().loom.activeId) },
  { id: "lens-surprise", label: "Surprise lens", keys: "alt+1", group: "View", run: () => store.setLens("surprise") },
  { id: "lens-fork", label: "Fork-Finder lens", keys: "alt+2", group: "View", run: () => store.setLens("fork") },
  { id: "lens-prov", label: "Provenance lens", keys: "alt+3", group: "View", run: () => store.setLens("provenance") },
  { id: "clean", label: "Clean reading mode", keys: "mod+.", group: "View", run: () => store.toggleClean() },
  { id: "inspectmode", label: "Toggle inspect mode (click tokens)", keys: "alt+I", group: "View", run: () => store.settings({ inspectMode: !store.get().settings.inspectMode }) },
  { id: "rail", label: "Toggle Loom Rail", keys: "mod+\\", group: "View", run: () => store.settings({ railOpen: !store.get().settings.railOpen }) },
  { id: "tilt", label: "Tilt the page / lay it flat", keys: "alt+T", group: "View", run: () => store.tilt() },
  { id: "font", label: "Toggle monospace / sans", group: "View", run: () => store.settings({ font: store.get().settings.font === "mono" ? "sans" : "mono" }) },
  { id: "theme", label: "Toggle light / dark theme", group: "View", run: () => store.settings({ theme: document.documentElement.dataset.theme === "dark" ? "light" : "dark" }) },
  { id: "palette", label: "Command palette", keys: "mod+K", group: "View", run: () => store.openPanel(store.get().panel === "palette" ? null : "palette") },
  { id: "settings", label: "Settings and connection", keys: "mod+,", group: "View", run: () => store.openPanel(store.get().panel === "settings" ? null : "settings") },
  { id: "copy", label: "Copy clean text", group: "File", run: () => void copyCleanText() },
  { id: "export", label: "Export .loom.json", group: "File", run: () => download(`${saveName()}.loom.json`, exportLoom(store.get().loom), "application/json") },
  { id: "import", label: "Import .loom.json\u2026", group: "File", run: pickLoomFile },
  { id: "html", label: "Export HTML viewer", group: "File", run: () => { const { loom, settings } = store.get(); download(`${saveName()}.html`, exportHtml(loom.title, activeNode(loom), settings.thresholds, settings.lens), "text/html"); } },
  { id: "new", label: "New empty loom", group: "File", run: () => store.newLoom() },
  { id: "demo", label: "Open the Demo Loom", group: "File", run: () => store.openDemo() },
];

const CODES: Record<string, string> = { "[": "BracketLeft", "]": "BracketRight", ".": "Period", ",": "Comma", "\\": "Backslash", Enter: "Enter" };

export function matches(e: KeyboardEvent, combo: string, mac: boolean): boolean {
  const parts = combo.split("+");
  const key = parts.pop()!;
  const mod = parts.includes("mod");
  if ((mac ? e.metaKey : e.ctrlKey) !== mod || (mac ? e.ctrlKey : e.metaKey)) return false;
  if (e.shiftKey !== parts.includes("shift") || e.altKey !== parts.includes("alt")) return false;
  if (CODES[key]) return e.code === CODES[key] || e.key === key;
  if (/\d/.test(key)) return e.code === `Digit${key}`;
  // With Command held, e.key follows the layout. With Option held it is a glyph, so use the position.
  return parts.includes("alt") ? e.code === `Key${key}` : e.key.toUpperCase() === key;
}

export const commandKeys = (id: string) => commands.find((c) => c.id === id)?.keys ?? "";
