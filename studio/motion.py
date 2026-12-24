"""
Renders the frames of moments.py. In the background, a few clips side by side:
  Blender -b --python studio/motion.py -- <captures> <out> word-restrained [word-bold ...] [only=<frame>]
"""
import math, os, sys, time
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import bpy
import workshop as W
import moments as M
from mathutils import Vector
from mathutils.geometry import tessellate_polygon

HINGE = 475.5

def turned(clay, start, degrees):
    """Lifts everything right of the hinge, from vertex `start` on, about the hinge"""
    c, s = math.cos(math.radians(degrees)), math.sin(math.radians(degrees))
    for i in range(start, len(clay.v)):
        x, y, z = clay.v[i]
        if x > HINGE:
            clay.v[i] = (HINGE + (x - HINGE) * c - z * s, y, (x - HINGE) * s + z * c)
            a, b, d = clay.n[i]
            clay.n[i] = (a * c - d * s, b, a * s + d * c)

def floor(page, loops, colour):
    flat = [Vector(p) for l in loops for p in l]
    i = page.ring([tuple(p) for p in flat], [(0, 0, 1)] * len(flat), colour)
    for a, b, e in tessellate_polygon([[Vector(p) for p in l] for l in loops]):
        n = (flat[b] - flat[a]).cross(flat[e] - flat[a]).z
        page.f.append((i + a, i + b, i + e) if n > 0 else (i + a, i + e, i + b))

def build(state, view, scale, samples=32):
    t = W.THEMES["dark"]
    c = W.lin(t["page"])
    s = W.scene_named("Weft motion")
    x0, y0, w, h = view
    W.light_and_eye(s, w, h)
    W.settings(s, w, h, scale, samples)
    s.cycles.adaptive_threshold = 0.03
    s.cycles.denoising_use_gpu = True
    s.render.use_persistent_data = False
    s.camera.location = (x0 + w / 2, -(y0 + h / 2), 1500)
    s.camera.data.clip_end = 3000
    if state.get("sun"):
        a = math.radians(state["sun"])
        x, y, z = W.SUN
        d = Vector((x * math.cos(a) - y * math.sin(a), x * math.sin(a) + y * math.cos(a), z)).normalized()
        next(o for o in s.collection.objects if o.type == "LIGHT").rotation_euler = d.to_track_quat("Z", "Y").to_euler()
    m = W.materials()
    page, tiles, glass, cords, holes = W.Clay(), W.Clay(), W.Clay(), W.Clay(), []
    for o in state["tiles"]:
        z, lift = o["z"], o["lift"]
        if z < 0:
            holes.append(W.groove(page, o["x"], o["y"], o["w"], o["h"], o["r"], -z, c, c, lip=1.0))
        elif z > 0.3:
            top = tuple(a + (b - a) * o["tint"] * 0.26 for a, b in zip(W.top_colour(t, z), o["colour"]))
            W.slab(tiles, o["x"], o["y"], o["w"], o["h"], o["r"], lift + z, W.lin(top), W.glaze(o["colour"]), foot=lift, lap=W.lap(min(1, z / 48)))
    beads = [r for r in state["rail"] if r["what"] == "bead"]
    W.furnish(dict(things=state["things"], rail=[r for r in state["rail"] if r["what"] != "bead"]), t, page, tiles, glass, cords, holes)
    for b in beads:
        W.pebble(glass, b["x"], b["y"], 9.5, 9.5, 8, W.lin(t["live"]))
    if "fold" in state:
        for l, r in ((0, HINGE), (HINGE, 951)):
            mine = [q for q in holes if l <= q[0][0] < r]
            floor(page, [[(l, 0, 0), (l, -585, 0), (r, -585, 0), (r, 0, 0)], *mine], c)
            body = W.lin("#0b0c0e")
            W.slab(tiles, l - (11 if l == 0 else 0), -11, r - l + 11, 607, 14, -0.4, body, foot=-11)
        for part in (page, tiles, glass, cords):
            turned(part, 0, state["fold"])
        table = W.lin("#3b3f45")
        page.f.append(tuple(page.ring([(-900, 900, -11), (-900, -1500, -11), (1900, -1500, -11), (1900, 900, -11)], [(0, 0, 1)] * 4, table) + q for q in range(4)))
    else:
        floor(page, [[(-300, 300, 0), (-300, -885, 0), (1251, -885, 0), (1251, 300, 0)], *holes], c)
    for k, part, mat in (("page", page, "page"), ("tiles", tiles, "tile"), ("pebbles", glass, "glass"), ("cords", cords, "cord")):
        if part.v:
            part.mesh(f"motion {k}", m[mat], s.collection)
    return s

if __name__ == "__main__" and "--" in sys.argv:
    folder, out, *names = sys.argv[sys.argv.index("--") + 1:]
    only = [int(n[5:]) for n in names if n.startswith("only=")]
    p = bpy.context.preferences.addons["cycles"].preferences
    p.compute_device_type = "METAL"
    p.get_devices()
    for d in p.devices:
        d.use = d.type == "METAL"
    W.calibrate()
    for name in (n for n in names if "=" not in n):
        m, states, order = M.frames(folder, name)
        os.makedirs(os.path.join(out, name), exist_ok=True)
        began = time.time()
        todo = [i for i in (sorted({order[min(o, len(order) - 1)][0] for o in only}) if only else range(len(states)))]
        for i in todo:
            path = os.path.join(out, name, f"{i:03d}.png")
            if only or not os.path.exists(path):
                W.render(build(states[i], m["view"], m["scale"]), path)
        print(f"CLIP {name}: {len(todo)} of {len(states)} pictures for {len(order)} frames, {(time.time() - began) / max(1, len(todo)):.2f} s each", flush=True)
