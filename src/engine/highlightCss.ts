/*
 * Styles for every highlight layer, as one table. The same rules are emitted as
 * ::highlight(name) for the primary engine and the HTML export, and as .name for
 * CodeMirror marks. Colours are custom properties, so a theme change is a repaint.
 */
const wash = (v: string) => `background-color:var(${v})`;

const RULES: { lens: string; layer: string; css: string }[] = [
  ...[1, 2, 3, 4, 5, 6, 7].map((i) => ({ lens: "surprise", layer: `weft-lp-${i}`, css: wash(`--lp-${i}`) })),
  { lens: "fork", layer: "weft-fork", css: wash("--fork") },
  { lens: "fork", layer: "weft-fork-strong", css: wash("--fork-strong") },
  { lens: "provenance", layer: "weft-prov-human", css: `${wash("--human-wash")};text-decoration:underline 2px var(--human)` },
  { lens: "provenance", layer: "weft-prov-human-unscored", css: `${wash("--human-wash")};text-decoration:underline dotted 2px var(--human)` },
  { lens: "provenance", layer: "weft-prov-override", css: `${wash("--override-wash")};text-decoration:underline wavy 1.5px var(--override)` },
  { lens: "provenance", layer: "weft-prov-splice", css: `${wash("--splice-wash")};text-decoration:underline double 1.5px var(--splice)` },
  { lens: "surprise", layer: "weft-unscored", css: `${wash("--unscored-wash")};text-decoration:underline dotted 1px var(--unscored)` },
  { lens: "fork", layer: "weft-unscored", css: `${wash("--unscored-wash")};text-decoration:underline dotted 1px var(--unscored)` },
];

export function highlightCss(kinds: ("highlight" | "class")[]): string {
  const sel = (kind: string, layer: string) => (kind === "class" ? `.${layer}` : `::highlight(${layer})`);
  // One selector per rule: an engine that rejects ::highlight() would drop a combined list.
  return kinds
    .flatMap((k) => [
      ...RULES.map((r) => `[data-lens="${r.lens}"] ${sel(k, r.layer)}{${r.css}}`),
      `${sel(k, "weft-active-token")}{background-color:var(--active-token);text-decoration:underline 2px var(--accent)}`,
    ])
    .join("\n");
}

export const THEME_VARS = {
  light: `--canvas:#ffffff;--chrome:#f7f8f8;--raised:#ffffff;--ink:#1c2024;--ink-2:#596069;--ink-3:#7a828b;--line:#e4e7ea;--hover:#eef0f2;
--accent:#2563d9;--accent-ink:#ffffff;--accent-wash:#e9f0fd;--danger:#b42318;
--lp-1:oklch(0.93 0.045 78 / .24);--lp-2:oklch(0.91 0.065 72 / .34);--lp-3:oklch(0.89 0.085 67 / .44);--lp-4:oklch(0.86 0.105 61 / .56);--lp-5:oklch(0.82 0.13 55 / .7);--lp-6:oklch(0.77 0.15 49 / .8);--lp-7:oklch(0.7 0.17 43 / .88);
--fork:oklch(0.8 0.1 262 / .45);--fork-strong:oklch(0.72 0.14 262 / .62);
--human:#2563d9;--human-wash:rgb(37 99 217 / .09);--override:#c21f63;--override-wash:rgb(194 31 99 / .13);--splice:#b07300;--splice-wash:rgb(176 115 0 / .15);
--unscored:#9aa2ab;--unscored-wash:rgb(120 130 140 / .08);--active-token:rgb(37 99 217 / .22);
--heat-0:#dfe3e7;--heat-1:#f3cf9f;--heat-2:#ecab66;--heat-3:#dd8138;--heat-4:#c2571a;--series-a:#2563d9;--series-b:#c2571a;--shadow:0 1px 2px rgb(20 25 30 / .06),0 8px 28px rgb(20 25 30 / .13);color-scheme:light`,
  dark: `--canvas:#17191c;--chrome:#1d2023;--raised:#24272b;--ink:#e3e6e9;--ink-2:#a3abb4;--ink-3:#828b95;--line:#30343a;--hover:#2a2e33;
--accent:#6f9df5;--accent-ink:#0f1318;--accent-wash:#222e44;--danger:#f0857a;
--lp-1:oklch(0.5 0.03 65 / .16);--lp-2:oklch(0.5 0.045 62 / .24);--lp-3:oklch(0.5 0.065 58 / .33);--lp-4:oklch(0.5 0.085 54 / .44);--lp-5:oklch(0.51 0.11 50 / .58);--lp-6:oklch(0.53 0.135 46 / .72);--lp-7:oklch(0.56 0.16 41 / .86);
--fork:oklch(0.6 0.13 262 / .38);--fork-strong:oklch(0.6 0.17 262 / .62);
--human:#5b8ff0;--human-wash:rgb(91 143 240 / .16);--override:#e0528c;--override-wash:rgb(224 82 140 / .24);--splice:#b98a1e;--splice-wash:rgb(185 138 30 / .26);
--unscored:#6d757e;--unscored-wash:rgb(150 160 170 / .08);--active-token:rgb(111 157 245 / .32);
--heat-0:#3b4047;--heat-1:#6b4c2e;--heat-2:#94602f;--heat-3:#bd7434;--heat-4:#e88f49;--series-a:#5b8ff0;--series-b:#d9752f;--shadow:0 1px 2px rgb(0 0 0 / .4),0 10px 32px rgb(0 0 0 / .5);color-scheme:dark`,
};

export const themeCss = () => `:root{${THEME_VARS.light}}\n:root[data-theme="dark"]{${THEME_VARS.dark}}`;
