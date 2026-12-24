export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

/** "mod+shift+R" to "⌘⇧R" on a Mac, "Ctrl+Shift+R" elsewhere */
export function keyLabel(combo: string): string {
  const parts = combo.split("+");
  if (!isMac) return parts.map((p) => ({ mod: "Ctrl", shift: "Shift", alt: "Alt", Enter: "Enter" })[p] ?? p).join("+");
  return parts.map((p) => ({ mod: "\u2318", shift: "\u21e7", alt: "\u2325", Enter: "\u21a9" })[p] ?? p).join("");
}

/** Make whitespace in a token visible: · for spaces, ↵ for newlines, ⇥ for tabs */
export const visibleToken = (t: string) => t.replaceAll(" ", "\u00b7").replaceAll("\n", "\u21b5").replaceAll("\t", "\u21e5");

export function percent(p: number): string {
  if (p >= 0.9995) return "100%";
  if (p >= 0.1) return `${(p * 100).toFixed(1)}%`;
  if (p >= 0.0001) return `${(p * 100).toFixed(2)}%`;
  return p > 0 ? "<0.01%" : "0%";
}

export const signed = (x: number, digits = 2) => (Math.abs(x) < 0.005 ? "0" : `${x > 0 ? "+" : "\u2212"}${Math.abs(x).toFixed(digits)}`);

export const snippet = (s: string, n: number) => {
  const t = s.replace(/\s+/g, " ").trim();
  return t.length > n ? `${t.slice(0, n).trimEnd()}\u2026` : t;
};

export function download(name: string, content: string, type: string) {
  const url = URL.createObjectURL(new Blob([content], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export const fileSlug = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-|-$/g, "").slice(0, 60) || "loom";
