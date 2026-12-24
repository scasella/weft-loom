import type { EngineName } from "../engine/types";
import { DEFAULT_THRESHOLDS, type Lens, type Thresholds } from "../loom/lenses";
import { BROWSER_MODELS, type BrowserModelId } from "../providers/browser/models";
import { BrowserProvider } from "../providers/browser/provider";
import { DemoProvider } from "../providers/demo";
import { OpenAICompatibleProvider, PRESETS, type ServerConfig } from "../providers/openai";
import type { InferenceProvider } from "../providers/types";

export interface Settings {
  lens: Lens;
  theme: "system" | "light" | "dark";
  font: "sans" | "mono";
  engine: "auto" | EngineName;
  spellcheck: boolean;
  /** Prototype: the light on the tiles moves as the phone turns */
  movingLight: boolean;
  railOpen: boolean;
  inspectMode: boolean;
  thresholds: Thresholds;
  autoPause: { on: boolean; entropy: number; minTop1: number };
  sampling: { maxTokens: number; temperature: number; topP: number; minP: number; topLogprobs: number };
  provider: "demo" | "browser" | "server";
  browserModel: BrowserModelId;
  server: ServerConfig;
}

/** False on a static host such as GitHub Pages, where nothing can forward requests. */
export const HAS_RELAY = !import.meta.env.VITE_HOSTED;

export const DEFAULT_SETTINGS: Settings = {
  lens: "surprise",
  theme: "system",
  font: "sans",
  engine: "auto",
  spellcheck: false,
  movingLight: false,
  railOpen: true,
  inspectMode: false,
  thresholds: DEFAULT_THRESHOLDS,
  autoPause: { on: false, entropy: 1.6, minTop1: 0 },
  sampling: { maxTokens: 160, temperature: 0.8, topP: 0.95, minP: 0.05, topLogprobs: 10 },
  provider: "demo",
  browserModel: "smollm2-360m",
  server: { kind: "llama", baseUrl: PRESETS.llama.baseUrl, model: "", mode: "completions", relay: HAS_RELAY, chatInstruction: "Continue the text. Reply with the continuation only." },
};

const KEY = "weft.settings";
const API_KEY = "weft.apiKey";

const TOUCH = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
/** No room for the rail beside the text, so it covers it. The same query is the custom variant "narrow" in app.css. */
export const NARROW =
  "(max-width: 599px) or ((max-width: 767px) and (max-height: 699px)) or ((max-width: 767px) and (pointer: fine)) or ((max-width: 859px) and (pointer: coarse) and (orientation: landscape))";
const wide = () => !matchMedia(NARROW).matches;

export function loadSettings(): Settings {
  // Touch: tapping inspects until you choose to write, and the smaller model is the safer fit for a phone's memory.
  const d: Settings = TOUCH ? { ...DEFAULT_SETTINGS, inspectMode: true, browserModel: "smollm2-135m" } : DEFAULT_SETTINGS;
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>;
    return {
      ...d,
      ...s,
      // On a narrow window the rail covers the text, so it starts closed there.
      railOpen: wide() && (s.railOpen ?? true),
      browserModel: s.browserModel && s.browserModel in BROWSER_MODELS ? s.browserModel : d.browserModel,
      lens: s.lens && s.lens !== "clean" ? s.lens : d.lens,
      thresholds: { ...d.thresholds, ...s.thresholds },
      autoPause: { ...d.autoPause, ...s.autoPause },
      sampling: { ...d.sampling, ...s.sampling },
      server: { ...d.server, ...s.server, ...(HAS_RELAY ? {} : { relay: false }), apiKey: sessionStorage.getItem(API_KEY) ?? undefined },
    };
  } catch {
    return { ...d, railOpen: wide() };
  }
}

/** The rail is always shut on a narrow screen, so that says nothing about what the visitor wants on a wide one. */
function railWhenWide(): boolean {
  return (JSON.parse(localStorage.getItem(KEY) ?? "{}") as Partial<Settings>).railOpen ?? true;
}

/** The API key goes to sessionStorage only: it is gone when the tab closes and is never exported. */
export function saveSettings(s: Settings): void {
  try {
    const { apiKey, ...server } = s.server;
    localStorage.setItem(KEY, JSON.stringify({ ...s, server, railOpen: wide() ? s.railOpen : railWhenWide() }));
    localStorage.setItem("weft.theme", s.theme);
    if (apiKey) sessionStorage.setItem(API_KEY, apiKey);
    else sessionStorage.removeItem(API_KEY);
  } catch {
    // Private mode or full storage: settings just do not persist.
  }
}

const demo = new DemoProvider();
export const makeProvider = (s: Settings): InferenceProvider =>
  s.provider === "demo" ? demo : s.provider === "browser" ? new BrowserProvider(s.browserModel) : new OpenAICompatibleProvider(s.server);
