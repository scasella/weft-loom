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

/** Where words stand out of the page, height says it, so the washes go. Underlines stay: they do not rely on colour. */
export const reliefCss = () =>
  [
    ...RULES.flatMap((r) => [`::highlight(${r.layer})`, `.${r.layer}`].map((s) => `[data-relief][data-lens="${r.lens}"] ${s}{background-color:transparent}`)),
    ...["::highlight(weft-active-token)", ".weft-active-token"].map((s) => `[data-relief] ${s}{background-color:transparent;text-decoration:none}`),
  ].join("\n");

/*
 * --ground is the slab of plaster the app is cut from and --raised what stands on it. --cast is the colour of a shadow
 * on the ground, --rim-* the lit and the turned-away edge. The HTML export stays flat and uses --canvas instead.
 */
export const THEME_VARS = {
  light: `--plaster:var(--plaster-light,none);--canvas:#fbfaf9;--chrome:#efeeed;--raised:#f5f3f1;--ink:#17191c;--ink-2:#41474e;--ink-3:#575d65;--line:rgb(60 68 80 / .17);--hover:rgb(60 68 80 / .08);
--ground:#d8d7d7;--trough:#cccccd;--cast:#9ea2a9;--cast-near:#8a9098;--cast-low:#92979f;--sunk:#8b9199;--rim-lit:rgb(255 255 255 / .9);--rim-dim:rgb(60 68 80 / .5);--halo:rgb(255 255 255 / .5);--lip:rgb(255 255 255 / .8);
--clay:#b9430f;--clay-lit:rgb(255 170 130 / .5);--clay-dim:rgb(70 18 0 / .55);--clay-sunk:#7a2a08;--clay-halo:rgb(255 122 69 / .3);--glaze-lit:255 138 96;--glaze-dim:158 88 68;--cord:#474d55;--cord-dim:#2f353c;--cord-lit:rgb(255 255 255 / .2);--knot:#ff7a35;
--accent:#1f4fd0;--accent-ink:#ffffff;--accent-wash:rgb(31 79 208 / .12);--danger:#a81f14;
--lp-1:oklch(0.93 0.045 78 / .24);--lp-2:oklch(0.91 0.065 72 / .34);--lp-3:oklch(0.89 0.085 67 / .44);--lp-4:oklch(0.86 0.105 61 / .56);--lp-5:oklch(0.82 0.13 55 / .7);--lp-6:oklch(0.77 0.15 49 / .8);--lp-7:oklch(0.7 0.17 43 / .88);
--fork:oklch(0.8 0.1 262 / .45);--fork-strong:oklch(0.72 0.14 262 / .62);
--human:#1f4fd0;--human-wash:rgb(37 99 217 / .09);--override:#c21f63;--override-wash:rgb(194 31 99 / .13);--splice:#8f5c00;--splice-wash:rgb(176 115 0 / .15);
--unscored:#757c86;--unscored-wash:rgb(120 130 140 / .08);--active-token:rgb(37 99 217 / .22);
--series-a:#1f4fd0;--series-b:#b9430f;--shadow:3px 3px 5px rgb(62 72 90 / .22),16px 15px 22px -4px rgb(62 72 90 / .36);color-scheme:light`,
  dark: `--plaster:var(--plaster-dark,none);--canvas:#17191c;--chrome:#1d2023;--raised:#3a3e44;--ink:#eceef0;--ink-2:#bcc3ca;--ink-3:#9ba4ad;--line:rgb(255 255 255 / .11);--hover:rgb(255 255 255 / .07);
--ground:#25282c;--trough:#1c1e21;--cast:#13161a;--cast-near:#0e1114;--cast-low:#0d0f12;--sunk:#0b0d10;--rim-lit:rgb(255 255 255 / .11);--rim-dim:rgb(0 0 0 / .5);--halo:rgb(255 255 255 / .02);--lip:rgb(255 255 255 / .055);
--clay:#c24d18;--clay-lit:rgb(255 170 120 / .4);--clay-dim:rgb(50 12 0 / .6);--clay-sunk:#6d2607;--clay-halo:transparent;--glaze-lit:255 107 49;--glaze-dim:134 59 29;--cord:#8a939e;--cord-dim:#525d69;--cord-lit:rgb(255 255 255 / .22);--knot:#ff8a4a;
--accent:#8fb2ff;--accent-ink:#0f1318;--accent-wash:rgb(143 178 255 / .16);--danger:#ff9a8d;
--lp-1:oklch(0.5 0.03 65 / .16);--lp-2:oklch(0.5 0.045 62 / .24);--lp-3:oklch(0.5 0.065 58 / .33);--lp-4:oklch(0.5 0.085 54 / .44);--lp-5:oklch(0.51 0.11 50 / .58);--lp-6:oklch(0.53 0.135 46 / .72);--lp-7:oklch(0.56 0.16 41 / .86);
--fork:oklch(0.6 0.13 262 / .38);--fork-strong:oklch(0.6 0.17 262 / .62);
--human:#8fb2ff;--human-wash:rgb(91 143 240 / .16);--override:#ff7fb0;--override-wash:rgb(224 82 140 / .24);--splice:#e0ad3c;--splice-wash:rgb(185 138 30 / .26);
--unscored:#7d8690;--unscored-wash:rgb(150 160 170 / .08);--active-token:rgb(111 157 245 / .32);
--series-a:#7ea6ff;--series-b:#f0823f;--shadow:3px 3px 6px rgb(0 0 0 / .4),16px 15px 24px -4px rgb(0 0 0 / .55);color-scheme:dark`,
};

export const themeCss = () => `:root{${THEME_VARS.light}}\n:root[data-theme="dark"]{${THEME_VARS.dark}}`;
