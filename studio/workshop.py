"""
The Weft page as real objects, built in Blender from what studio/capture.mjs wrote down. 1 unit is 1 CSS px.

One workshop: everything is a slab, a groove, a pebble or a cord, with the same rounded edge, in the same light.
Nothing is downloaded and nothing is painted by hand. Run build(...) in Blender, then render(...).
"""
import json, math, os
import bpy
import numpy as np
from mathutils.geometry import tessellate_polygon

# --- The light. The direction is the app's own (src/relief/lamp.ts); the width of the sun and the share of the sky are fixed here once.
SUN = (-0.719, 0.695, 0.6)
SUN_WIDTH = math.radians(4.2)
SKY = (0.34, 0.38, 0.435)  # what a point in full shadow still gets, of 1 in the open; a little cool, so the sun is a little warm

# --- The family. Heights in px.
EDGE = 2.0      # radius of every rounded edge
GROOVE = 4.0    # depth of every groove
KEY, CLAY, CHIP, DOWN = 5.0, 7.0, 2.5, 2.2
HOLLOW = 2.6

def lin(h):
    c = [int(h[i:i + 2], 16) / 255 for i in (1, 3, 5)] if isinstance(h, str) else h
    return tuple(v / 12.92 if v <= 0.04045 else ((v + 0.055) / 1.055) ** 2.4 for v in c)

THEMES = {
    "dark": dict(page="#25282c", tile="#353a40", tall="#626973", key="#3a3e44", trough="#1c1e21", cord="#8a939e", live="#2f5cf0", clay="#c24d18", glaze="#ff6a2a", knot="#ff8a4a", ball="#f3f1ef", accent="#8fb2ff"),
    "light": dict(page="#d8d7d7", tile="#f6f3f0", tall="#f6f3f0", key="#f5f3f1", trough="#cccccd", cord="#474d55", live="#2f5cf0", clay="#b9430f", glaze="#ff7a45", knot="#ff7a35", ball="#f6f4f2", accent="#1f4fd0"),
}

# How each material answers this light: (gain, sheen) for each colour channel, filled in by calibrate().
CAL = {}

class Clay:
    """Collects vertices, faces, their normals and colours, and makes one mesh of them."""
    def __init__(self):
        self.v, self.f, self.n, self.c = [], [], [], []

    def ring(self, pts, normals, colour):
        i = len(self.v)
        self.v += pts
        self.n += normals
        self.c += [(*colour, 1.0)] * len(pts)
        return i

    def stitch(self, a, b, count):
        for k in range(count):
            m = (k + 1) % count
            self.f.append((a + k, a + m, b + m, b + k))

    def mesh(self, name, material, collection):
        gain, sheen = CAL.get(material.name, ((1, 1, 1), (0, 0, 0)))
        self.c = [(*(min(0.96, max(0.0, (q - s) / g)) for q, g, s in zip(c, gain, sheen)), 1.0) for c in self.c]
        me = bpy.data.meshes.new(name)
        me.from_pydata(self.v, [], self.f)
        me.polygons.foreach_set("use_smooth", [True] * len(me.polygons))
        att = me.color_attributes.new("paint", "FLOAT_COLOR", "POINT")
        att.data.foreach_set("color", np.array(self.c, dtype=np.float32).ravel())
        me.normals_split_custom_set_from_vertices(self.n)
        ob = bpy.data.objects.new(name, me)
        me.materials.append(material)
        collection.objects.link(ob)
        return ob

def corners(r):
    return max(4, min(28, int(4 + r * 1.2)))

def outline(x, y, w, h, r, inset, z, seg):
    """Points of a rounded rectangle, drawn in by `inset`, going round against the clock as seen from above, and the way out at each."""
    r = min(r, w / 2, h / 2)
    k = max(r - inset, 0.0)
    ax, ay = w / 2 - max(r, inset), h / 2 - max(r, inset)
    cx, cy = x + w / 2, -(y + h / 2)
    pts, out = [], []
    for q in range(4):
        sx, sy = ((1, 1), (-1, 1), (-1, -1), (1, -1))[q]
        for i in range(seg + 1):
            a = (q + i / seg) * math.pi / 2
            pts.append((cx + sx * ax + k * math.cos(a), cy + sy * ay + k * math.sin(a), z))
            out.append((math.cos(a), math.sin(a)))
    return pts, out

def slab(clay, x, y, w, h, r, top, colour, side=None, foot=0.0, edge=EDGE, lap=0.0):
    """
    A raised piece with a rounded upper edge. `side` is the glaze on its sides, which laps over the edge as far as `lap`
    says: 0 stops below the edge, 1 covers all of it.
    """
    side = side or colour
    seg = corners(r)
    e = min(edge, (top - foot) * 0.6, w / 2 - 0.05, h / 2 - 0.05)
    n = 4 * (seg + 1)
    rings = [(0, foot, 0.0, side), (0, top - e, 0.0, side)]
    steps = 8
    done = False
    for i in range(1, steps + 1):
        a = i / steps * math.pi / 2
        if not done and i / steps > lap:
            p = rings[-1]
            rings.append((p[0], p[1], p[2], colour))
            done = True
        rings.append((e * (1 - math.cos(a)), top - e + e * math.sin(a), a, side if not done else colour))
    last = None
    for inset, z, a, c in rings:
        pts, out = outline(x, y, w, h, r, inset, z, seg)
        i = clay.ring(pts, [(o[0] * math.cos(a), o[1] * math.cos(a), math.sin(a)) for o in out], c)
        if last is not None:
            clay.stitch(last, i, n)
        last = i
    clay.f.append(tuple(range(last, last + n)))

def groove(clay, x, y, w, h, r, depth, colour, page, lip=1.0, fillet=None):
    """A hollow: a rounded lip in the material of the page, a wall, and a floor that curves up into it. Returns the hole it needs in the page."""
    seg = corners(r)
    n = 4 * (seg + 1)
    lip = min(lip, depth * 0.45)
    fil = min(depth - lip, fillet if fillet is not None else 2.2, w / 2 - 0.1, h / 2 - 0.1)
    rings = []
    for i in range(6):
        a = i / 5 * math.pi / 2  # from lying flat to standing upright
        rings.append((-lip * (1 - math.sin(a)), -lip * (1 - math.cos(a)), (-math.sin(a), math.cos(a)), page))
    rings.append((*rings[-1][:3], colour))
    for i in range(7):
        a = i / 6 * math.pi / 2
        rings.append((fil * (1 - math.cos(a)), -depth + fil * (1 - math.sin(a)), (-math.cos(a), math.sin(a)), colour))
    last = None
    for inset, z, (side, up), c in rings:
        pts, out = outline(x, y, w, h, r, inset, z, seg)
        i = clay.ring(pts, [(o[0] * side, o[1] * side, up) for o in out], c)
        if last is not None:
            clay.stitch(last, i, n)
        last = i
    clay.f.append(tuple(range(last, last + n)))
    return outline(x, y, w, h, r, -lip, 0, seg)[0]

def pebble(clay, x, y, r, high, z, colour, seg=40, rows=20):
    """A ball pressed flat to `high` above and below its middle at z"""
    last = None
    for j in range(rows + 1):
        a = -math.pi / 2 + math.pi * j / rows
        k, up = math.cos(a), math.sin(a)
        pts, ns = [], []
        for i in range(seg):
            b = 2 * math.pi * i / seg
            pts.append((x + r * k * math.cos(b), -y + r * k * math.sin(b), z + high * up))
            m = (k * math.cos(b) / r, k * math.sin(b) / r, up / high)
            s = math.sqrt(sum(q * q for q in m)) or 1
            ns.append(tuple(q / s for q in m))
        i = clay.ring(pts, ns, colour)
        if last is not None:
            clay.stitch(last, i, seg)
        last = i

def cord(clay, points, r, z, colour, seg=18):
    """A round cord laid along points, with rounded ends"""
    p = np.array(points, dtype=float) * (1, -1)
    keep = [0] + [i for i in range(1, len(p)) if np.linalg.norm(p[i] - p[i - 1]) > 1e-3]
    p = p[keep]
    last = None
    for i in range(len(p)):
        t = p[min(i + 1, len(p) - 1)] - p[max(i - 1, 0)]
        t /= np.linalg.norm(t) or 1
        side = (-t[1], t[0])
        pts, ns = [], []
        for k in range(seg):
            b = 2 * math.pi * k / seg
            m = (side[0] * math.cos(b), side[1] * math.cos(b), math.sin(b))
            ns.append(m)
            pts.append((p[i][0] + r * m[0], p[i][1] + r * m[1], z + r * m[2]))
        j = clay.ring(pts, ns, colour)
        if last is not None:
            clay.stitch(last, j, seg)
        last = j
    for q in (p[0], p[-1]):
        pebble(clay, q[0], -q[1], r, r, z, colour, seg, 10)

# --- Materials

def material(name, rough, spec, tooth, bump, pit=0.0):
    """Painted clay. `tooth` sizes the grain in px and `bump` is how deep it goes in px."""
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    t.nodes.clear()
    new = t.nodes.new
    out, p, paint = new("ShaderNodeOutputMaterial"), new("ShaderNodeBsdfPrincipled"), new("ShaderNodeVertexColor")
    paint.layer_name = "paint"
    t.links.new(paint.outputs["Color"], p.inputs["Base Color"])
    p.inputs["Specular IOR Level"].default_value = spec
    t.links.new(p.outputs[0], out.inputs[0])
    at = new("ShaderNodeNewGeometry").outputs["Position"]
    def noise(size, detail, rough_):
        n = new("ShaderNodeTexNoise")
        n.inputs["Scale"].default_value = 1 / size
        n.inputs["Detail"].default_value = detail
        n.inputs["Roughness"].default_value = rough_
        t.links.new(at, n.inputs["Vector"])
        return n.outputs["Fac"]
    if bump:
        b = new("ShaderNodeBump")
        b.inputs["Strength"].default_value = 1
        b.inputs["Distance"].default_value = bump
        t.links.new(noise(tooth, 5, 0.6), b.inputs["Height"])
        t.links.new(b.outputs[0], p.inputs["Normal"])
    r = new("ShaderNodeMapRange")
    r.inputs["To Min"].default_value, r.inputs["To Max"].default_value = rough - 0.08, rough + 0.08
    t.links.new(noise(tooth * 2.3, 3, 0.5), r.inputs["Value"])
    t.links.new(r.outputs[0], p.inputs["Roughness"])
    return m

def materials():
    return dict(
        page=material("weft page", 0.92, 0.25, 7.0, 0.55),
        tile=material("weft tile", 0.55, 0.20, 9.0, 0.10),
        glass=material("weft pebble", 0.30, 0.5, 9.0, 0.0),
        cord=material("weft cord", 0.60, 0.20, 3.0, 0.08),
    )

# --- The page

def top_colour(t, z):
    k = max(0.0, min(1.0, z / 48))
    return tuple(a + (b - a) * k for a, b in zip([int(t["tile"][i:i + 2], 16) / 255 for i in (1, 3, 5)], [int(t["tall"][i:i + 2], 16) / 255 for i in (1, 3, 5)]))

def scene_named(name):
    s = bpy.data.scenes.get(name)
    if s:
        for o in list(s.collection.all_objects):
            me = o.data
            bpy.data.objects.remove(o)
            if me and me.users == 0:
                (bpy.data.meshes if isinstance(me, bpy.types.Mesh) else bpy.data.cameras if isinstance(me, bpy.types.Camera) else bpy.data.lights).remove(me)
        return s
    return bpy.data.scenes.new(name)

def light_and_eye(s, w, h):
    cam = bpy.data.objects.new("eye", bpy.data.cameras.new("eye"))
    cam.data.type = "ORTHO"
    cam.data.ortho_scale = max(w, h)
    cam.data.clip_end = 1000
    cam.location = (w / 2, -h / 2, 500)
    s.collection.objects.link(cam)
    s.camera = cam
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    from mathutils import Vector
    d = Vector(SUN).normalized()
    sun.rotation_euler = d.to_track_quat("Z", "Y").to_euler()
    rest = [1 - v for v in SKY]
    full = max(rest)
    sun.data.color = [v / full for v in rest]
    sun.data.energy = full * math.pi / d.z
    sun.data.angle = SUN_WIDTH
    s.collection.objects.link(sun)
    w_ = bpy.data.worlds.get("weft sky") or bpy.data.worlds.new("weft sky")
    w_.use_nodes = True
    bg = w_.node_tree.nodes.get("Background") or w_.node_tree.nodes.new("ShaderNodeBackground")
    bg.inputs[0].default_value = (*SKY, 1)
    bg.inputs[1].default_value = 1
    s.world = w_

def settings(s, w, h, scale=2, samples=192):
    s.render.engine = "CYCLES"
    s.cycles.device = "GPU"
    s.cycles.samples = samples
    s.cycles.use_adaptive_sampling = True
    s.cycles.adaptive_threshold = 0.015
    s.cycles.use_denoising = True
    s.cycles.denoiser = "OPENIMAGEDENOISE"
    s.cycles.max_bounces = 6
    s.cycles.diffuse_bounces = 4
    s.cycles.sample_clamp_indirect = 4
    s.render.resolution_x, s.render.resolution_y = int(w * scale), int(h * scale)
    s.render.resolution_percentage = 100
    s.render.filter_size = 1.2
    s.view_settings.view_transform = "Standard"  # a colour in the scene is the same colour on the screen
    s.view_settings.look = "None"
    s.display_settings.display_device = "sRGB"
    s.render.image_settings.file_format = "PNG"
    s.render.image_settings.color_mode = "RGB"

def lap(share):
    """How far the glaze comes over the edge, of a word at this share of the greatest height"""
    return 0.12 + 0.55 * share

def glaze(colour):
    """No paint gives back all the light that falls on it."""
    return tuple(v * 0.82 for v in lin(colour))

def raise_tile(tiles, t, x, y, w, h, r, z, side, tint=0.0, faded=1.0):
    """A word: a slab with glazed sides. The taller it is, the further the glaze laps over its edge, and in the dark the lighter it is."""
    share = min(1.0, z / 48)
    c = top_colour(t, z)
    c = tuple(a + (b - a) * tint * 0.26 for a, b in zip(c, side))
    slab(tiles, x, y, w, h, r, z, lin(c), glaze(side), lap=lap(share))

def furnish(d, t, page, tiles, glass, cords, holes):
    """Every control and the rail"""
    c = {k: lin(v) for k, v in t.items()}
    def mixed(col, off):  # a key that is not available is the page showing through it
        return tuple(a * 0.45 + b * 0.55 for a, b in zip(col, c["page"])) if off else col
    for o in d["things"]:
        k, x, y, w, h = o["kind"], o["x"], o["y"], o["w"], o["h"]
        off = o.get("off")
        inside = any(q["kind"] == "trough" and q["x"] < x and q["y"] < y and q["x"] + q["w"] > x + w and q["y"] + q["h"] > y + h for q in d["things"])
        if k in ("trough", "field"):
            holes.append(groove(page, x, y, w, h, 12 if k == "field" else h / 2, GROOVE, c["trough"], c["page"]))
        elif k == "key":
            slab(tiles, x, y, w, h, h / 2, DOWN if o.get("down") else KEY, mixed(c["key"], off), foot=-GROOVE if inside else 0)
        elif k == "clay":
            slab(tiles, x, y, w, h, h / 2, CLAY, c["clay"])
        elif k == "chip":
            slab(tiles, x, y, w, h, 6, CHIP, c["key"])
        elif k == "cube":
            z = 1.2 + o["step"] * 1.55
            side = [int(t["glaze"][i:i + 2], 16) / 255 for i in (1, 3, 5)]
            slab(tiles, x, y, w, h, 4, z, lin(top_colour(t, o["step"] / 7 * 46)), glaze(side), lap=lap(o["step"] / 7))
        elif k == "switch":
            holes.append(groove(page, x, y, w, h, h / 2, GROOVE, c["clay"] if o["on"] else c["trough"], c["page"]))
            r = h / 2 - 4
            pebble(glass, x + 4 + r + (w - 8 - 2 * r) * o["on"], y + h / 2, r, 4.6, -GROOVE + 4.6, c["ball"])
        elif k == "slider":
            r, mid = min(13, h / 2 - 2), y + h / 2
            holes.append(groove(page, x, mid - 3, w, 6, 3, 3.0, c["trough"], c["page"], lip=0.7))
            at = x + r + (w - 2 * r) * o["fill"]
            cord(cords, [(x + 3, mid), (at, mid)], 2.1, -1.6, c["accent"])
            pebble(glass, at, mid, r, 6.2, 1.5, c["ball"])
        elif k == "bar":
            cord(cords, [(x + h / 2, y + h / 2), (x + max(w, h + 0.1) - h / 2, y + h / 2)], h / 2, h * 0.2, c["live"] if o.get("fork") else c["cord"])
    for o in d["rail"]:
        if o["what"] in ("cord", "live", "knot"):
            r = o["wide"] / 2
            cord(cords, o["points"], r, {"cord": 1.9, "live": 2.1, "knot": 2.2}[o["what"]], c[o["what"]])
        elif o["what"] == "peg":
            pebble(glass, o["x"], o["y"], o["r"], o["r"] * 0.75, 2.2, c["live"] if o["on"] else c["ball"])

def build(d, theme, name="Weft target", scale=2, samples=192, heights=None, words=True):
    """`words=False` leaves the raised words out: the page as it is around them, for what lies under the controls."""
    if not CAL:
        calibrate()
    t = THEMES[theme]
    s = scene_named(name)
    W, H = d["w"], d["h"]
    light_and_eye(s, W, H)
    settings(s, W, H, scale, samples)
    m = materials()
    page, tiles, glass, cords, holes = Clay(), Clay(), Clay(), Clay(), []
    c = lin(t["page"])
    bottom = d["pane"]["y"] + d["pane"]["h"]
    for i, o in enumerate(d["tiles"] if words else []):
        if o["y"] > bottom + 4 or o["y"] + o["h"] < d["pane"]["y"] - 4:
            continue
        z = o["z"] if heights is None else heights[i]
        if z < 0:
            holes.append(groove(page, o["x"], o["y"], o["w"], o["h"], o["r"], -z, c, c, lip=1.0))
        elif z > 0.3:
            raise_tile(tiles, t, o["x"], o["y"], o["w"], o["h"], o["r"], z, o["colour"], o["tint"])
    furnish(d, t, page, tiles, glass, cords, holes)
    rim = [(-300, 300, 0), (-300, -H - 300, 0), (W + 300, -H - 300, 0), (W + 300, 300, 0)]
    loops = [rim, *holes]
    from mathutils import Vector
    flat = [Vector(p) for l in loops for p in l]
    i = page.ring([tuple(p) for p in flat], [(0, 0, 1)] * len(flat), c)
    for a, b, e in tessellate_polygon([[Vector(p) for p in l] for l in loops]):
        n = (flat[b] - flat[a]).cross(flat[e] - flat[a]).z
        page.f.append((i + a, i + b, i + e) if n > 0 else (i + a, i + e, i + b))
    for k, part, mat in (("page", page, "page"), ("tiles", tiles, "tile"), ("pebbles", glass, "glass"), ("cords", cords, "cord")):
        if part.v:
            part.mesh(f"{name} {k}", m[mat], s.collection)
    return s

def calibrate():
    """
    Lays a black and a grey piece of every material flat in the light and measures them. With that, a flat piece lying in
    the open has exactly the colour that the app gives it, so what is left to compare is shape, shadow and bounced light.
    """
    CAL.clear()
    s = scene_named("Weft calibration")
    m = materials()
    light_and_eye(s, 800, 200)
    settings(s, 800, 200, 1, 256)
    s.cycles.use_denoising = False
    for i, k in enumerate(m):
        for j, a in enumerate((0.0, 0.5)):
            c = Clay()
            x, y = 100 + 200 * i, -50 - 100 * j
            c.f.append(tuple(c.ring([(x - 40, y - 40, 0), (x + 40, y - 40, 0), (x + 40, y + 40, 0), (x - 40, y + 40, 0)], [(0, 0, 1)] * 4, (a, a, a)) + q for q in range(4)))
            c.mesh(f"patch {k} {a}", m[k], s.collection)
    s.render.image_settings.file_format = "OPEN_EXR"
    path = os.path.join(bpy.app.tempdir, "weft-calibration.exr")
    render(s, path)
    im = bpy.data.images.load(path)
    px = np.array(im.pixels[:]).reshape(200, 800, -1)[::-1, :, :3]
    bpy.data.images.remove(im)
    for i, k in enumerate(m):
        x = 100 + 200 * i
        lo, hi = (px[50 + 100 * j - 25:50 + 100 * j + 25, x - 25:x + 25].mean((0, 1)) for j in (0, 1))
        CAL[m[k].name] = (tuple(float(v) for v in (hi - lo) / 0.5), tuple(float(v) for v in lo))
    return CAL

def render(s, path):
    s.render.filepath = path
    bpy.ops.render.render(write_still=True, scene=s.name)
    return path

def load(path):
    return json.load(open(path))
