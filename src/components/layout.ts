import { useSyncExternalStore } from "react";
import { store } from "../state/store";

/*
 * Three shapes, chosen by size and pointer:
 *   float  mouse and keyboard: the inspector floats beside its token
 *   sheet  touch, narrow or upright: the inspector rises from the bottom
 *   dock   touch, wide: two equal halves, text on the left and tools on the right
 *
 * Dock is what an open iPhone Duo gets. Safari 27 gives pages no fold or posture
 * information (half-open looks the same as flat), so the halves simply always
 * meet in the middle, where the hinge is.
 */
export type Layout = "float" | "sheet" | "dock";
const touch = matchMedia("(pointer: coarse)");
const dock = matchMedia("(pointer: coarse) and (min-width: 860px) and (orientation: landscape)");
const wide = matchMedia("(min-width: 768px)");

export const isTouch = () => touch.matches;
export const layout = (): Layout => (dock.matches ? "dock" : touch.matches ? "sheet" : "float");

const subscribe = (f: () => void) => {
  for (const q of [touch, dock]) q.addEventListener("change", f);
  return () => {
    for (const q of [touch, dock]) q.removeEventListener("change", f);
  };
};
export const useLayout = () => useSyncExternalStore(subscribe, layout);

/** On a narrow screen the rail covers the text, so folding closes it and unfolding brings it back. */
export function followWidth(): () => void {
  let open = store.get().settings.railOpen || !wide.matches;
  const change = () => {
    if (!wide.matches) open = store.get().settings.railOpen;
    store.settings({ railOpen: wide.matches && open });
  };
  wide.addEventListener("change", change);
  return () => wide.removeEventListener("change", change);
}

/**
 * Keeps the app in the part of the page the on-screen keyboard leaves visible.
 * iOS slides the page up under the browser bar instead of making it shorter.
 */
export function followKeyboard(): () => void {
  const v = window.visualViewport;
  if (!v) return () => {};
  const root = document.documentElement;
  const change = () => {
    if (v.scale > 1.01) return; // the visitor zoomed in: leave the layout alone
    // Unfolding with the keyboard up, Safari 27 reports a negative height. An open iPhone Duo's keyboard takes about half.
    const height = v.height > 100 ? v.height : innerHeight / 2;
    const keyboard = isTouch() && innerHeight - height > 120;
    const was = root.hasAttribute("data-keyboard");
    root.style.setProperty("--app-top", keyboard ? `${v.offsetTop}px` : "0px");
    root.style.setProperty("--app-height", keyboard ? `${height}px` : "100%");
    root.toggleAttribute("data-keyboard", keyboard);
    // Only when the keyboard is for the text, not for a search box or a name.
    const writing = document.activeElement?.closest("[data-canvas]");
    if (keyboard && !was && writing) requestAnimationFrame(() => store.surface?.revealOffset(store.surface.getSelection().start, dock.matches ? 72 : 32));
  };
  v.addEventListener("resize", change);
  v.addEventListener("scroll", change);
  window.addEventListener("resize", change);
  return () => {
    v.removeEventListener("resize", change);
    v.removeEventListener("scroll", change);
    window.removeEventListener("resize", change);
  };
}
