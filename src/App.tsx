import { useCallback, useEffect, useState } from "react";
import { Canvas } from "./components/Canvas";
import { Controls, Header, Shelf, StatusBar, Toasts } from "./components/Chrome";
import { commands, matches } from "./components/commands";
import { DiffModal } from "./components/DiffModal";
import { isMac } from "./components/format";
import { followKeyboard, followWidth, useHingeY, useLayout } from "./components/layout";
import { LoomRail } from "./components/LoomRail";
import { Palette } from "./components/Palette";
import { SettingsDrawer } from "./components/SettingsDrawer";
import type { EngineName } from "./engine/types";
import { store } from "./state/store";
import { useStore } from "./state/useStore";

function onKeyDown(e: KeyboardEvent) {
  const { panel, diff, inspector, streaming, tilted } = store.get();
  const cmd = commands.find((c) => c.keys && matches(e, c.keys, isMac));
  if (cmd) {
    e.preventDefault();
    e.stopPropagation();
    // A dialog owns the keyboard, apart from the shortcut that closes it.
    if ((panel || diff) && cmd.id !== panel) return;
    if (!e.repeat || cmd.id === "prev" || cmd.id === "next") cmd.run();
    return;
  }
  if (e.key === "Escape" && !panel && !diff) {
    if (tilted) store.tilt(false);
    else if (inspector) {
      store.closeInspector();
      store.surface?.focus();
    } else if (streaming.size) store.stopAll();
  }
}

export function App() {
  const [engine, setEngine] = useState<EngineName | null>(null);
  const rail = useStore((s) => s.settings.railOpen);
  const panel = useStore((s) => s.panel);
  const diff = useStore((s) => s.diff);
  const inspecting = useStore((s) => s.inspector !== null);
  const layout = useLayout();
  const hinge = useHingeY();
  const halves = rail || inspecting;
  const onEngine = useCallback((e: EngineName) => setEngine(e), []);

  useEffect(() => {
    window.addEventListener("keydown", onKeyDown, true);
    const save = () => document.visibilityState === "hidden" && void store.save();
    document.addEventListener("visibilitychange", save);
    const offs = [followWidth(), followKeyboard()];
    return () => {
      for (const off of offs) off();
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("visibilitychange", save);
    };
  }, []);

  return (
    <div
      className="fixed inset-x-0 top-(--app-top) flex h-(--app-height) flex-col"
      onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
      onDrop={(e) => {
        const f = e.dataTransfer.files[0];
        if (!f) return;
        e.preventDefault();
        void store.importFile(f);
      }}
    >
      <Header />
      <div className={`relative flex min-h-0 flex-1 ${layout === "float" || layout === "dock" ? "" : "flex-col"}`} data-panes>
        <main
          className={`flex min-h-0 min-w-0 flex-col ${layout === "dock" && halves ? "w-1/2 shrink-0" : layout === "stack" && rail ? "h-(--upper) shrink-0 typing:h-auto typing:flex-1" : "flex-1"}`}
          style={layout === "stack" ? ({ "--upper": `calc(${hinge}px - var(--head))` } as React.CSSProperties) : undefined}
        >
          <Canvas onEngine={onEngine} />
          {layout === "float" && <Shelf />}
        </main>
        {(layout === "sheet" || layout === "stack") && <Controls layout={layout} />}
        {rail && <LoomRail />}
      </div>
      {layout === "dock" && <Controls layout={layout} />}
      {layout === "float" && <StatusBar engine={engine} />}
      {panel === "palette" && <Palette />}
      {panel === "settings" && <SettingsDrawer engine={engine} />}
      {diff && <DiffModal />}
      <Toasts />
    </div>
  );
}
