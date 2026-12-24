import { describe, expect, it } from "vitest";
import { applyEdit, activeNode, appendTokens, applyScores, createLoom } from "../src/loom/dag";
import { allLayers, DEFAULT_THRESHOLDS, LAYER_NAMES } from "../src/loom/lenses";
import { tok } from "./helpers";

const layer = (ls: ReturnType<typeof allLayers>, name: string) => ls.find((l) => l.name === name)!.ranges;
const t = { ...DEFAULT_THRESHOLDS, forkEntropy: 0.6, forkMargin: 0.05, overrideSurprise: 3 };

const base = createLoom("");
const loom = appendTokens(base, base.rootId, [
  tok("sure", -0.01),
  tok(" split", Math.log(0.5), [[" other", Math.log(0.49)]]), // tiny margin
  tok(" wide", Math.log(0.6), [[" b", Math.log(0.2)], [" c", Math.log(0.2)]]), // high entropy
  tok(" calm", Math.log(0.95), [[" d", Math.log(0.04)]]),
]);

describe("layers", () => {
  it("always lists every named layer, so none keeps stale ranges", () => {
    expect(allLayers(activeNode(loom), t).map((l) => l.name).sort()).toEqual(LAYER_NAMES.filter((n) => n !== "weft-active-token").sort());
  });

  it("Fork-Finder keeps only high-entropy or low-margin tokens, and follows the thresholds", () => {
    const n = activeNode(loom);
    const forks = (x: Partial<typeof t>) => {
      const ls = allLayers(n, { ...t, ...x });
      return [...layer(ls, "weft-fork"), ...layer(ls, "weft-fork-strong")].map((r) => n.text.slice(r.start, r.end)).sort();
    };
    expect(forks({})).toEqual([" split", " wide"]);
    expect(forks({ forkMargin: 0 })).toEqual([" split", " wide"]); // " split" also has H ~ 0.69
    expect(forks({ forkMargin: 0, forkEntropy: 0.8 })).toEqual([" wide"]);
    expect(forks({ forkMargin: 0, forkEntropy: 3 })).toEqual([]);
  });

  it("marks edited text unscored and human, then splits it by surprise once scored", () => {
    const e = applyEdit(loom, loom.rootId, "sure split zebra calm");
    let ls = allLayers(activeNode(e.loom), t);
    expect(layer(ls, "weft-unscored")).toEqual([{ start: 10, end: 21 }]);
    expect(layer(ls, "weft-prov-human-unscored")).toEqual([{ start: 11, end: 16 }]);
    const s = applyScores(e.loom, e.id, [tok("sure"), tok(" split"), tok(" zebra", -9), tok(" calm")]);
    ls = allLayers(activeNode(s), t);
    expect(layer(ls, "weft-unscored")).toEqual([]);
    expect(layer(ls, "weft-prov-override")).toEqual([{ start: 10, end: 16 }]);
    expect(layer(ls, "weft-prov-model")).toEqual([{ start: 0, end: 10 }, { start: 16, end: 21 }]);
  });
});
