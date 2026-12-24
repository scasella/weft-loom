/** The tooth of the plaster: smooth noise that repeats, as heights from 0 to about 1 */
export function noise(n: number, octaves: [cells: number, amp: number][]): Float32Array {
  const out = new Float32Array(n * n);
  let seed = 7;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (const [cells, amp] of octaves) {
    const grid = Float32Array.from({ length: cells * cells }, random);
    const at = (i: number, j: number) => grid[(j % cells) * cells + (i % cells)];
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const u = (x / n) * cells;
        const v = (y / n) * cells;
        const i = Math.floor(u);
        const j = Math.floor(v);
        const f = (u - i) ** 2 * (3 - 2 * (u - i));
        const g = (v - j) ** 2 * (3 - 2 * (v - j));
        out[y * n + x] += amp * ((at(i, j) * (1 - f) + at(i + 1, j) * f) * (1 - g) + (at(i, j + 1) * (1 - f) + at(i + 1, j + 1) * f) * g);
      }
    }
  }
  return out;
}

/**
 * Lights that noise from the upper left and hands it to CSS, so nothing needs downloading. Each theme has its own:
 * a white fleck that barely shows on pale plaster is a scratch on dark plaster.
 */
export function layPlaster() {
  const n = 384;
  const h = noise(n, [[24, 0.7], [64, 0.45], [128, 0.3], [192, 0.2]]);
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = n;
  const c = canvas.getContext("2d");
  if (!c) return;
  const img = c.createImageData(n, n);
  const lay = (theme: "light" | "dark", dim: number, most: number, sunny: number, shady: number) => {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        // Rising toward the lower right means facing the sun.
        const slope = h[((y + 1) % n) * n + ((x + 1) % n)] - h[((y + n - 1) % n) * n + ((x + n - 1) % n)];
        const k = (y * n + x) * 4;
        img.data[k] = img.data[k + 1] = img.data[k + 2] = slope > 0 ? 255 : dim;
        img.data[k + 3] = Math.min(most, Math.abs(slope) * (slope > 0 ? sunny : shady));
      }
    }
    c.putImageData(img, 0, 0);
    canvas.toBlob((b) => b && document.documentElement.style.setProperty(`--plaster-${theme}`, `url(${URL.createObjectURL(b)})`));
  };
  lay("light", 40, 40, 62, 20);
  lay("dark", 0, 14, 7, 22);
}
