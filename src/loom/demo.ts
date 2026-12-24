import { DEMO_MODEL, DEMO_PROMPT, type Sequence, promptTokens, sequences } from "../providers/demoCorpus";
import { appendTokens, applyScores, createLoom, forkWithToken } from "./dag";
import type { Loom } from "./types";

const SAMPLING = { model: DEMO_MODEL, temperature: 0.75, topP: 0.95, minP: 0.05 };

/** Tokens a sequence adds after leaving its source, cut at the last sentence end within `max`. */
function own(s: Sequence, max: number) {
  let end = Math.min(s.tokens.length, s.forkToken + max);
  for (let i = end - 1; i > s.forkToken + 12; i--) {
    if (/[.!?]["”]?\n*$/.test(s.tokens[i].text)) {
      end = i + 1;
      break;
    }
  }
  return s.tokens.slice(s.forkToken, end);
}

/** The first-run workspace: one prompt, a trunk, and six real branches on two levels. */
export function createDemoLoom(): Loom {
  let loom = createLoom(DEMO_PROMPT, "The lighthouse keeper", { ...SAMPLING, label: "Trunk", pinned: true });
  const root = loom.rootId;
  loom = applyScores(loom, root, promptTokens);
  loom = appendTokens(loom, root, own(sequences[0], 112));

  const branch = (source: string, seqIndex: number, length: number, label: string): string => {
    const s = sequences[seqIndex];
    const [first, ...rest] = own(s, length);
    const alt = first.topK.find((c) => c.token === first.text) ?? { token: first.text, logprob: first.logprob, prob: Math.exp(first.logprob) };
    const f = forkWithToken(loom, source, s.starts[s.forkToken], alt, first.topK, { label });
    loom = appendTokens(f.loom, f.id, rest);
    return f.id;
  };

  const faint = branch(root, 5, 48, "the faint water");
  branch(faint, 43, 40, "ankle-deep");
  const night = branch(root, 1, 48, "a long night");
  branch(root, 4, 48, "gone mad");
  branch(night, 42, 40, "the tower");
  branch(root, 38, 48, "or a pulse");
  return { ...loom, activeId: root };
}
