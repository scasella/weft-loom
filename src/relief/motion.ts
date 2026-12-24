/** Safari asks before a page may feel the phone move, only after a tap, and forgets the answer when it is restarted. */
type Asking = { requestPermission?: () => Promise<"granted" | "denied"> };

export interface Motion {
  /** ask: needs a tap first. silent: allowed, but nothing heard so far. It may still come, so keep listening. */
  state: "ask" | "asking" | "on" | "refused" | "silent";
  /** The last time the light moved: how often it was redrawn a second, and the longest wait between two pictures. */
  last: { fps: number; worst: number } | null;
}

let now: Motion = { state: "ask", last: null };
const hearers = new Set<() => void>();
const set = (p: Partial<Motion>) => {
  now = { ...now, ...p };
  for (const f of hearers) f();
};

export const motion = {
  get: () => now,
  subscribe(f: () => void) {
    hearers.add(f);
    return () => void hearers.delete(f);
  },
  /** Call it straight from the tap. Without one it only finds out whether the answer was yes before. */
  async ask() {
    if (typeof DeviceOrientationEvent === "undefined") return set({ state: "silent" });
    const { requestPermission } = DeviceOrientationEvent as unknown as Asking;
    if (!requestPermission) return set({ state: "on" });
    try {
      const answer = requestPermission.call(DeviceOrientationEvent);
      set({ state: "asking" });
      set({ state: (await answer) === "granted" ? "on" : "refused" });
    } catch {
      set({ state: "ask" });
    }
  },
  moved: (last: Motion["last"]) => set({ last }),
  /** Hands over every reading until the returned function is called. */
  listen(hear: (beta: number, gamma: number) => void): () => void {
    let heard = false;
    const on = (e: DeviceOrientationEvent) => {
      if (e.beta === null || e.gamma === null) return;
      heard = true;
      if (now.state === "silent") set({ state: "on" });
      hear(e.beta, e.gamma);
    };
    addEventListener("deviceorientation", on);
    const timer = setTimeout(() => !heard && set({ state: "silent" }), 1500);
    return () => {
      clearTimeout(timer);
      removeEventListener("deviceorientation", on);
    };
  },
};
