import { useMemo, useState } from "react";
import { store } from "../state/store";
import { commands } from "./commands";
import { keyLabel } from "./format";
import { isTouch } from "./layout";
import { nodeName } from "./LoomRail";
import { Modal } from "./Modal";

interface Item {
  id: string;
  label: string;
  hint: string;
  run: () => void;
}

export function Palette() {
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const items = useMemo<Item[]>(() => {
    const { loom } = store.get();
    return [
      ...commands.filter((c) => c.id !== "palette").map((c) => ({ id: c.id, label: c.label, hint: c.keys ? keyLabel(c.keys) : "", run: c.run })),
      ...Object.keys(loom.nodes).map((id) => ({ id, label: `Go to: ${nodeName(loom, id)}`, hint: `${loom.nodes[id].spans.length} tokens`, run: () => store.activate(id) })),
    ];
  }, []);
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const shown = items.filter((x) => words.every((w) => x.label.toLowerCase().includes(w)));
  const at = Math.min(i, shown.length - 1);
  const close = () => store.openPanel(null);
  const pick = (x?: Item) => {
    if (!x) return;
    close();
    // Let the dialog hand focus back to the editor first: some commands read or move the caret.
    setTimeout(x.run, 0);
  };
  return (
    <Modal label="Command palette" onClose={close} className="mx-auto mt-[12vh] w-[min(520px,calc(100vw-32px))] p-0 touch:mt-[calc(var(--app-top)+12px)] touch:max-h-[calc(100dvh-24px)] touch:w-[min(520px,calc(100vw-24px))] dock:ml-[calc(50vw+8px)] dock:w-[calc(50vw-24px)]">
      <input
        autoCapitalize="off"
        autoCorrect="off"
        autoFocus={!isTouch()} // on touch, show the list before the keyboard covers it
        className="w-full border-b border-line bg-transparent px-5 py-3.5 text-[16px] outline-none placeholder:text-ink-3"
        placeholder="Type a command or a branch name"
        aria-label="Search commands"
        role="combobox" aria-expanded="true" aria-controls="palette-list" aria-activedescendant={shown[at] && `cmd-${shown[at].id}`}
        value={q}
        onChange={(e) => { setQ(e.target.value); setI(0); }}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown") setI(Math.min(at + 1, shown.length - 1));
          else if (e.key === "ArrowUp") setI(Math.max(0, at - 1));
          else if (e.key === "Enter" && !e.metaKey && !e.ctrlKey) pick(shown[at]);
          else return;
          e.preventDefault();
        }}
      />
      <ul id="palette-list" role="listbox" className="max-h-[52vh] overflow-y-auto overscroll-contain p-1.5 touch:max-h-[calc(100dvh-84px)] typing:max-h-[calc(var(--app-height)-76px)] typing:dock:max-h-[calc(var(--app-height)-136px)]">
        {shown.map((x, k) => (
          <li
            key={x.id} id={`cmd-${x.id}`} role="option" aria-selected={k === at}
            ref={(el) => { if (k === at) el?.scrollIntoView({ block: "nearest" }); }}
            className={`flex cursor-pointer items-center gap-3 rounded-lg px-3.5 py-2 touch:min-h-11 touch:text-[15px] ${k === at && !isTouch() ? "bg-hover" : ""}`}
            onMouseMove={() => k !== at && setI(k)}
            onClick={() => pick(x)}
          >
            <span className="truncate">{x.label}</span>
            <span className="kbd ml-auto touch:hidden shrink-0 tabular-nums">{x.hint}</span>
          </li>
        ))}
        {!shown.length && <li className="px-2.5 py-2 text-ink-3">No command or branch matches.</li>}
      </ul>
    </Modal>
  );
}
