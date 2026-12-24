import { useSyncExternalStore } from "react";
import { hinge } from "./hinge";
import { NARROW } from "../state/settings";
import { store } from "../state/store";

/*
 * Four shapes, chosen by size and pointer:
 *   float  mouse and keyboard: the inspector floats beside its token
 *   sheet  touch, narrow: every control within reach of a thumb, and the inspector rises from the bottom
 *   dock   touch, wide: like an open book, with the text on the left page and the tools on the right
 *   stack  touch, large and upright: like a small laptop, with the text above and the tools below
 *
 * Sheet is a closed iPhone Duo, dock an open one, and stack an open one turned upright. Safari 27 gives pages no fold
 * or posture information (half-open looks the same as flat), so the halves simply always meet where the hinge is.
 */
export type Layout = "float" | "sheet" | "dock" | "stack";
const touch = matchMedia("(pointer: coarse)");
// The same queries are custom variants in app.css.
const dock = matchMedia("(pointer: coarse) and (min-width: 860px) and (orientation: landscape)");
const stack = matchMedia("(pointer: coarse) and (min-width: 600px) and (min-height: 700px) and (orientation: portrait)");
const narrow = matchMedia(NARROW);

export const isTouch = () => touch.matches;
export const layout = (): Layout => (dock.matches ? "dock" : stack.matches ? "stack" : touch.matches ? "sheet" : "float");

const subscribe = (f: () => void) => {
  for (const q of [touch, dock, stack]) q.addEventListener("change", f);
  return () => {
    for (const q of [touch, dock, stack]) q.removeEventListener("change", f);
  };
};
export const useLayout = () => useSyncExternalStore(subscribe, layout);

const hingeY = () => hinge(document.documentElement.clientHeight, outerHeight);
const onResize = (f: () => void) => {
  addEventListener("resize", f);
  return () => removeEventListener("resize", f);
};
export const useHingeY = () => useSyncExternalStore(onResize, hingeY);

/** On a narrow screen the rail covers the text, so folding closes it and unfolding brings it back. */
export function followWidth(): () => void {
  let open = store.get().settings.railOpen || narrow.matches;
  const change = () => {
    if (narrow.matches) open = store.get().settings.railOpen;
    store.settings({ railOpen: !narrow.matches && open });
  };
  narrow.addEventListener("change", change);
  return () => narrow.removeEventListener("change", change);
}

/**
 * Keeps the app in the part of the page the on-screen keyboard leaves visible.
 * iOS covers the page, and may slide it up under the browser bar, instead of making it shorter.
 */
export function followKeyboard(): () => void {
  const v = window.visualViewport;
  if (!v) return () => {};
  const root = document.documentElement;
  let shape = "";
  let width = innerWidth;
  let folded = false;
  let settled: ReturnType<typeof setTimeout> | undefined;
  const reveal = () =>
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (root.hasAttribute("data-keyboard")) store.surface?.revealOffset(store.surface.getSelection().start, dock.matches ? 72 : 32);
      }),
    );
  const change = () => {
    if (v.scale > 1.01) return; // the visitor zoomed in: leave the layout alone
    // iOS only shows a keyboard while a field has focus, so a bad reading cannot outlive it.
    const field = document.activeElement?.closest<HTMLElement>('input, textarea, [contenteditable="true"]');
    const mayType = isTouch() && !!field && field.inputMode !== "none";
    // Weft fits the screen, so the page itself never needs to scroll. Safari scrolls it anyway to reach a caret.
    if (mayType && window.scrollY > 0) window.scrollTo(0, 0);
    // Not innerHeight, which Safari shrinks along with the visible part once it has scrolled.
    const full = root.clientHeight;
    // Folding or unfolding with the keyboard up, Safari 27 then reports a height that is too small, even negative.
    // Measured on an iPhone Duo: 46% of the page or more when right, 39% or less when wrong. Use half instead.
    // Without a fold a small height is real: a tall keyboard on a small phone. A phone on its side has less left too.
    if (!mayType) width = innerWidth;
    folded = mayType && (folded || innerWidth !== width);
    const least = folded ? full * (full > 450 ? 0.42 : 0.3) : 60;
    const height = v.height > least ? v.height : full / 2;
    const keyboard = mayType && full - height > 120;
    root.style.setProperty("--app-top", keyboard ? `${v.offsetTop}px` : "0px");
    root.style.setProperty("--app-height", keyboard ? `${height}px` : "100%");
    root.toggleAttribute("data-keyboard", keyboard);
    // Bring the caret back when the space for it changes, but only if the keyboard is for the text, not a search box or a name.
    const now = keyboard && field.closest("[data-canvas]") ? `${innerWidth} ${Math.round(height / 40)}` : "";
    if (now && now !== shape) {
      reveal();
      // And again once Safari has finished moving things: unfolding takes it several steps.
      clearTimeout(settled);
      settled = setTimeout(reveal, 300);
    }
    shape = now;
  };
  // Focus may be moving to another field, so look once it has landed.
  const later = () => setTimeout(change);
  const offs = ([[v, "resize", change], [v, "scroll", change], [window, "resize", change], [document, "focusin", later], [document, "focusout", later]] as const).map(([target, type, f]) => {
    target.addEventListener(type, f);
    return () => target.removeEventListener(type, f);
  });
  return () => {
    clearTimeout(settled);
    offs.forEach((off) => off());
  };
}
