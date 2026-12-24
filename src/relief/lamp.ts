/*
 * The moving light, as arithmetic. The lamp hangs still in the room, so when the phone turns, its light turns the other
 * way across the page. Only a part of the turn is shown, and never much: the controls are lit by a light that stays.
 */

/** x to the right, y down the page, z up from it */
export type Vec = readonly [number, number, number];

/** Direction to the light across the page, and how fast its light drops */
export interface Sun {
  x: number;
  y: number;
  drop: number;
}

/** Up and to the left. The same light falls on the CSS controls. */
export const SUN: Sun = { x: -0.719, y: -0.695, drop: 0.6 };

const RAD = Math.PI / 180;
/** Turns beyond this take the resting pose along, so the light answers at once when the phone turns back. */
const LEASH = 20 * RAD;
/** How far the light goes at the end of the leash */
export const MOST = 6 * RAD;
/** Less than this is a hand holding still, or the sensor's own noise. */
const WAKE = 0.9 * RAD;
/** Once it has stayed within that for so long, the phone is at rest. */
const REST_MS = 300;
/**
 * Then, after so long, the light goes home and stays there: pages are read by the light they were made for. Sooner, and
 * an unsteady hand would send it home and out again all the time; later, and it would hardly ever get there.
 */
const HOME_MS = 1500;
/** How slowly it goes */
const GLIDE_MS = 350;

const unit = ([x, y, z]: Vec): Vec => {
  const n = Math.hypot(x, y, z) || 1;
  return [x / n, y / n, z / n];
};
const cross = (a: Vec, b: Vec): Vec => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const dot = (a: Vec, b: Vec) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const between = (a: Vec, b: Vec) => Math.atan2(Math.hypot(...cross(a, b)), dot(a, b));
const turned = (v: Vec, axis: Vec, angle: number): Vec => {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  const k = dot(axis, v) * (1 - c);
  const w = cross(axis, v);
  return [v[0] * c + w[0] * s + axis[0] * k, v[1] * c + w[1] * s + axis[1] * k, v[2] * c + w[2] * s + axis[2] * k];
};

export const HOME: Vec = unit([SUN.x, SUN.y, SUN.drop]);

export function sunFrom(v: Vec): Sun {
  if (v === HOME) return SUN;
  const flat = Math.hypot(v[0], v[1]);
  return { x: v[0] / flat, y: v[1] / flat, drop: v[2] / flat };
}

/** One step of the way toward `to`; the very same `to` once it is too close to see. */
export function nearer(v: Vec, to: Vec, share: number): Vec {
  if (between(v, to) < 0.0008) return to;
  return unit([v[0] + (to[0] - v[0]) * share, v[1] + (to[1] - v[1]) * share, v[2] + (to[2] - v[2]) * share]);
}

/**
 * Which way is up, as seen from the page. It comes from gravity, so it does not drift, and has no pose where it jumps,
 * as the angles themselves do when a phone is held upright.
 */
export function upFrom(beta: number, gamma: number, screenAngle: number): Vec {
  const b = beta * RAD;
  const g = gamma * RAD;
  const a = screenAngle * RAD;
  const x = -Math.cos(b) * Math.sin(g);
  const y = Math.sin(b);
  return [x * Math.cos(a) - y * Math.sin(a), -(x * Math.sin(a) + y * Math.cos(a)), Math.cos(b) * Math.cos(g)];
}

export class Lamp {
  /** Where the light should be */
  aim: Vec = HOME;
  /** The pose in which the light is at home: the way the phone was held when it last lay still */
  private rest: Vec | null = null;
  private held: Vec = HOME;
  private smooth: Vec = HOME;
  private since = 0;
  private then = 0;
  private following = false;

  /** Takes one reading. True if the light has somewhere new to go. */
  feel(up: Vec, now: number): boolean {
    const passed = Math.min(64, now - this.then);
    this.then = now;
    if (!this.rest) {
      this.rest = this.held = this.smooth = up;
      return false;
    }
    this.smooth = unit([0, 1, 2].map((i) => this.smooth[i] + (up[i] - this.smooth[i]) * 0.35) as unknown as Vec);
    if (between(this.smooth, this.held) > WAKE) {
      this.held = this.smooth;
      this.since = now;
      this.following = true;
    } else if (this.following && now - this.since > REST_MS) {
      this.following = false;
      // Measure from where it lies. It may have stopped just short of the next step, where noise would wake it again.
      this.held = this.smooth;
    }
    if (!this.following) {
      if (this.aim === HOME || now - this.since < HOME_MS) return false;
      this.rest = nearer(this.rest, this.smooth, 1 - Math.exp(-passed / GLIDE_MS));
    }

    let axis = cross(this.rest, this.smooth);
    let angle = between(this.rest, this.smooth);
    if (angle < 1e-6) {
      const away = this.aim !== HOME;
      this.aim = HOME;
      return away;
    }
    axis = unit(axis);
    if (angle > LEASH) {
      this.rest = turned(this.rest, axis, angle - LEASH);
      angle = LEASH;
    }
    return this.go(turned(HOME, axis, (angle / LEASH) * MOST));
  }

  private go(to: Vec): boolean {
    if (between(to, this.aim) < 0.0004) return false;
    this.aim = to;
    return true;
  }
}
