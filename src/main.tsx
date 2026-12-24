import { createRoot } from "react-dom/client";
import { App } from "./App";
import { highlightCss, reliefCss, themeCss } from "./engine/highlightCss";
import { layPlaster } from "./relief/plaster";
import { store } from "./state/store";
import "./styles/app.css";

const style = document.createElement("style");
style.textContent = `${themeCss()}\n${highlightCss(["highlight", "class"])}\n${reliefCss()}`;
document.head.append(style);
layPlaster();

// Lens, theme and font are attributes on <html>: switching one restyles the
// highlights that are already registered, without touching the text or React.
const darkQuery = matchMedia("(prefers-color-scheme: dark)");
function applyAttributes() {
  const { lens, theme, font } = store.get().settings;
  const d = document.documentElement.dataset;
  const mode = theme === "system" ? (darkQuery.matches ? "dark" : "light") : theme;
  if (d.lens !== lens) d.lens = lens;
  if (d.theme !== mode) d.theme = mode;
  if (d.font !== font) d.font = font;
}
applyAttributes();
store.subscribe(applyAttributes);
darkQuery.addEventListener("change", applyAttributes);

void store.init();
createRoot(document.getElementById("root")!).render(<App />);

// For the browser tests and for poking around in the console.
declare global {
  interface Window {
    weft: typeof store;
  }
}
window.weft = store;
