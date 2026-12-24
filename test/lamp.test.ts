import { describe, expect, it } from "vitest";
import { between, HOME, Lamp, MOST, nearer, SUN, sunFrom, upFrom, type Vec } from "../src/relief/lamp";

/** Holds a pose for a while, at 60 readings a second */
const hold = (lamp: Lamp, t: number, ms: number, pose: (t: number) => Vec) => {
  let moved = 0;
  let last = -Infinity;
  for (const end = t + ms; t < end; t += 16) if (lamp.feel(pose(t), t)) (moved++, (last = t));
  return { t, moved, last };
};
/** What a sensor and a hand add to a phone that is held still */
const shaky = (beta: number, gamma: number, by: number, angle = 0) => (t: number) => upFrom(beta + by * Math.sin(t * 0.051) * Math.cos(t * 0.017), gamma + by * Math.sin(t * 0.043 + 1), angle);

describe("the lamp", () => {
  it("is where it always was, however the phone is held to begin with", () => {
    for (const [b, g] of [[0, 0], [45, 0], [90, 0], [120, 10], [30, -60], [-170, 5]]) {
      const lamp = new Lamp();
      hold(lamp, 0, 1000, () => upFrom(b, g, 0));
      expect(lamp.aim).toBe(HOME);
    }
    expect(sunFrom(HOME)).toBe(SUN);
  });
  it("does not stir while the phone is at rest, before or after it was turned", () => {
    const lamp = new Lamp();
    const first = hold(lamp, 0, 10000, shaky(40, 0, 0.3));
    expect(first.moved).toBe(0);
    const turn = hold(lamp, first.t, 500, (t) => upFrom(40 + (t - first.t) / 50, 0, 0));
    expect(turn.moved).toBeGreaterThan(10);
    const after = hold(lamp, turn.t, 10000, shaky(50, 0, 0.3));
    expect(after.last - turn.t).toBeLessThan(4000);
    expect(lamp.aim).toBe(HOME);
  });
  it("goes home once the phone lies still in a new pose, slowly, and answers every way from there", () => {
    const lamp = new Lamp();
    hold(lamp, 0, 1000, shaky(10, 0, 0.2));
    hold(lamp, 1000, 800, (t) => upFrom(10 + (t - 1000) / 23, 0, 0)); // sitting up, by 35 degrees
    const far = between(HOME, lamp.aim);
    expect(far).toBeGreaterThan(MOST / 2);
    let step = 0;
    let was = lamp.aim;
    for (let t = 1800; t < 5800; t += 16) {
      lamp.feel(upFrom(44.8, 0, 0), t);
      step = Math.max(step, between(was, lamp.aim));
      was = lamp.aim;
    }
    expect(lamp.aim).toBe(HOME);
    expect(step).toBeLessThan(MOST / 12); // a glide, not a jump
    hold(lamp, 5800, 300, (t) => upFrom(44.8 + (t - 5800) / 30, 0, 0));
    expect(between(HOME, lamp.aim)).toBeGreaterThan(0.02);
  });
  it("stays at rest wherever it was put down, not only where the last movement was noticed", () => {
    // Random noise, but the same every time
    let seed = 7;
    const noise = () => (((seed = (seed * 48271) % 2147483647) / 2147483647) - 0.5) * 0.6;
    let woken = 0;
    for (let n = 0; n < 200; n++) {
      const lamp = new Lamp();
      const by = 3 + (n % 40) / 4;
      const pose = (turn: number) => upFrom(40 + turn + noise(), noise(), 0);
      const { t } = hold(lamp, 0, 600, (t) => pose((by * t) / 600));
      hold(lamp, t, 1000, () => pose(by));
      hold(lamp, t + 1000, 4000, () => pose(by)); // the light goes home
      if (hold(lamp, t + 5000, 5000, () => pose(by)).moved) woken++;
    }
    expect(woken).toBe(0);
  });
  it("never goes far, however the phone is turned, and comes home with it", () => {
    const lamp = new Lamp();
    let far = 0;
    let step = 0;
    let was = lamp.aim;
    for (let t = 0; t < 60000; t += 16) {
      lamp.feel(upFrom(45 + 80 * Math.sin(t / 900), 85 * Math.sin(t / 1300), 0), t);
      far = Math.max(far, between(HOME, lamp.aim));
      step = Math.max(step, between(was, lamp.aim));
      was = lamp.aim;
    }
    expect(far).toBeLessThan(MOST + 0.001);
    expect(far).toBeGreaterThan(MOST * 0.9);
    expect(step).toBeLessThan(MOST / 4); // no jumps
    const small = new Lamp();
    let { t } = hold(small, 0, 200, () => upFrom(40, 0, 0));
    ({ t } = hold(small, t, 400, () => upFrom(52, 0, 0)));
    expect(between(HOME, small.aim)).toBeGreaterThan(0.04);
    hold(small, t, 800, () => upFrom(40, 0, 0));
    expect(between(HOME, small.aim)).toBeLessThan(0.006);
  });
  it("hangs in the room: raise the right edge and it stands higher, so shadows shorten; lower it and they grow", () => {
    const after = (gamma: number) => {
      const lamp = new Lamp();
      hold(lamp, 0, 100, () => upFrom(0, 0, 0));
      hold(lamp, 100, 600, () => upFrom(0, gamma, 0));
      return sunFrom(lamp.aim).drop;
    };
    expect(after(-15)).toBeGreaterThan(SUN.drop + 0.05);
    expect(after(15)).toBeLessThan(SUN.drop - 0.05);
  });
  it("feels the same to the reader whichever way up the screen is", () => {
    // Tipping the top of the page up, held upright (0°) and on an open iPhone Duo (270°)
    const close = (a: Vec, b: Vec) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i], 9));
    for (const tip of [0, 20, 60]) {
      close(upFrom(tip, 0, 0), upFrom(0, tip, 270));
      close(upFrom(tip, 0, 0), upFrom(0, -tip, 90));
    }
    // The two ways a phone on its edge can be described
    close(upFrom(30, 90, 0), upFrom(150, -90, 0));
  });
  it("arrives, rather than creeping closer for ever", () => {
    let v = HOME;
    const to = sunFrom(HOME) && ([-0.55, -0.6, 0.58] as Vec);
    let n = 0;
    while (v !== to && n < 1000) (v = nearer(v, to, 0.17)), n++;
    expect(n).toBeLessThan(40);
  });
});
