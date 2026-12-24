import { useCallback, useEffect, useState } from "react";
import { Canvas } from "./components/Canvas";
import { Header, LensBar, StatusBar, Toasts } from "./components/Chrome";
import { commands, matches } from "./components/commands";
import { DiffModal } from "./components/DiffModal";
import { isMac } from "./components/format";
import { LoomRail } from "./components/LoomRail";
import { Palette } from "./components/Palette";
import { SettingsDrawer } from "./components/SettingsDrawer";
import type { EngineName } from "./engine/types";
import { store } from "./state/store";
import { useStore } from "./state/useStore";

function onKeyDown(e: KeyboardEvent) {
  const { panel, diff, inspector, streaming } = store.get();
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
    if (inspector) {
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
  const onEngine = useCallback((e: EngineName) => setEngine(e), []);

  useEffect(() => {
    window.addEventListener("keydown", onKeyDown, true);
    const save = () => document.visibilityState === "hidden" && void store.save();
    document.addEventListener("visibilitychange", save);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("visibilitychange", save);
    };
  }, []);

  return (
    <div
      className="flex h-full flex-col"
      onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
      onDrop={(e) => {
        const f = e.dataTransfer.files[0];
        if (!f) return;
        e.preventDefault();
        void store.importFile(f);
      }}
    >
      <Header />
      <div className="relative flex min-h-0 flex-1">
        <main className="flex min-w-0 flex-1 flex-col">
          <LensBar />
          <Canvas onEngine={onEngine} />
        </main>
        {rail && <LoomRail />}
      </div>
      <StatusBar engine={engine} />
      {panel === "palette" && <Palette />}
      {panel === "settings" && <SettingsDrawer engine={engine} />}
      {diff && <DiffModal />}
      <Toasts />
    </div>
  );
}
