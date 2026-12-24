import { useSyncExternalStore } from "react";
import { type AppState, store } from "./store";

/** Subscribe to one slice. The selector must return a stable reference for unchanged state. */
export function useStore<T>(select: (s: AppState) => T): T {
  return useSyncExternalStore(store.subscribe, () => select(store.get()));
}
