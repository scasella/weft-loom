"""
The two surfaces, made in Blender and baked: pale plaster for the page, fired clay with a satin glaze for the tiles.
Each one is modelled as real relief on a torus, so that it repeats without a seam, then baked down to slope, occlusion and
roughness. No light is baked in: the app lights the slopes itself, from wherever the sun is.
Run bake(folder) in Blender, then `python3 studio/surfaces.py <folder> <file.webp>` packs the maps into one small picture.
"""
import math, os, sys
import numpy as np

SPAN = 192  # px of the page that one map covers
SIZE = 192  # texels of a map
FINE = 256  # vertices across the modelled relief

def bake(folder):
    import bpy
    os.makedirs(folder, exist_ok=True)
    was = bpy.context.window.scene
    s = bpy.data.scenes.get("Weft surfaces") or bpy.data.scenes.new("Weft surfaces")
    for o in list(s.collection.all_objects):
        me = o.data
        bpy.data.objects.remove(o)
        bpy.data.meshes.remove(me)
    bpy.context.window.scene = s
    s.render.engine = "CYCLES"
    s.cycles.device = "GPU"
    s.cycles.use_denoising = False
    s.world = bpy.data.worlds.get("weft open sky") or bpy.data.worlds.new("weft open sky")
    try:
        for name, spec in SURFACES.items():
            low = plane(bpy, s, f"{name} flat", 2, np.zeros((2, 2)), 1)
            height = shoot(bpy, s, low, material(bpy, f"weft {name} height", spec["height"], "emit"), "EMIT", FINE, 16)
            height = (height - height.mean()) * spec["deep"]
            rough = shoot(bpy, s, low, material(bpy, f"weft {name} rough", spec["rough"], "emit"), "EMIT", SIZE, 16)
            high = plane(bpy, s, f"{name} relief", FINE, height, 3)
            low.data.materials.clear()
            low.data.materials.append(bpy.data.materials["weft bake target"])
            normal = shoot(bpy, s, low, None, "NORMAL", SIZE, 16, high)
            open_ = shoot(bpy, s, low, None, "AO", SIZE, 256, high)
            n = normal * 2 - 1
            np.savez(os.path.join(folder, f"{name}.npz"), sx=-n[..., 0] / n[..., 2], sy=-n[..., 1] / n[..., 2], ao=open_[..., 0], rough=rough, height=height)
            for o in (low, high):
                me = o.data
                bpy.data.objects.remove(o)
                bpy.data.meshes.remove(me)
    finally:
        bpy.context.window.scene = was
    return folder

def plane(bpy, s, name, n, height, copies):
    """A square sheet of SPAN px, or 3 by 3 of them so that the middle one has neighbours, as deep as `height` says"""
    k = (n - 1) if copies == 1 else n * copies
    g = np.arange(k + 1) / (n - 1 if copies == 1 else n) - (copies - 1) / 2
    x, y = np.meshgrid(g, g)
    z = np.zeros_like(x) if copies == 1 else np.tile(height, (copies, copies))[np.arange(k + 1) % (n * copies)][:, np.arange(k + 1) % (n * copies)]
    v = np.stack([x * SPAN, y * SPAN, z], -1).reshape(-1, 3)
    i = np.arange(k * (k + 1)).reshape(k, k + 1)[:, :k].ravel()
    f = np.stack([i, i + 1, i + k + 2, i + k + 1], -1)
    me = bpy.data.meshes.new(name)
    me.vertices.add(len(v)); me.vertices.foreach_set("co", v.astype(np.float32).ravel())
    me.loops.add(f.size); me.loops.foreach_set("vertex_index", f.ravel())
    me.polygons.add(len(f)); me.polygons.foreach_set("loop_start", np.arange(len(f)) * 4); me.polygons.foreach_set("loop_total", np.full(len(f), 4))
    me.polygons.foreach_set("use_smooth", np.full(len(f), True))
    me.update(calc_edges=True)
    uv = me.uv_layers.new(name="flat")
    uv.data.foreach_set("uv", (v[f.ravel()][:, :2] / SPAN).astype(np.float32).ravel())
    o = bpy.data.objects.new(name, me)
    s.collection.objects.link(o)
    return o

def material(bpy, name, recipe, _):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    t = m.node_tree
    t.nodes.clear()
    new, link = t.nodes.new, t.links.new
    def maths(op, *a, clamp=False):
        n = new("ShaderNodeMath"); n.operation = op; n.use_clamp = clamp
        for i, v in enumerate(a):
            if isinstance(v, (int, float)): n.inputs[i].default_value = v
            else: link(v, n.inputs[i])
        return n.outputs[0]
    sep = new("ShaderNodeSeparateXYZ")
    link(new("ShaderNodeUVMap").outputs[0], sep.inputs[0])
    def ring(across, down, seed):
        """A point on a torus: `across` and `down` say how many features fit along each way round"""
        out = []
        for k, cells in ((0, across), (1, down)):
            a = maths("MULTIPLY", sep.outputs[k], 2 * math.pi)
            for f in ("COSINE", "SINE"):
                out.append(maths("ADD", maths("MULTIPLY", maths(f, a), cells / (2 * math.pi)), seed))
        c = new("ShaderNodeCombineXYZ")
        for i in range(3): link(out[i], c.inputs[i])
        return c.outputs[0], out[3]
    def noise(across, down=None, detail=4.0, rough=0.55, seed=0.0):
        n = new("ShaderNodeTexNoise"); n.noise_dimensions = "4D"
        n.inputs["Scale"].default_value = 1; n.inputs["Detail"].default_value = detail; n.inputs["Roughness"].default_value = rough
        v, w = ring(across, down or across, seed)
        link(v, n.inputs["Vector"]); link(w, n.inputs["W"])
        return n.outputs[0]
    def pits(cells, size, seed=0.0):
        """0 on the surface, 1 at the bottom of a small round pit"""
        n = new("ShaderNodeTexVoronoi"); n.voronoi_dimensions = "4D"
        n.inputs["Scale"].default_value = 1; n.inputs["Randomness"].default_value = 1
        v, w = ring(cells, cells, seed)
        link(v, n.inputs["Vector"]); link(w, n.inputs["W"])
        r = new("ShaderNodeMapRange"); r.interpolation_type = "SMOOTHSTEP"
        for i, q in ((1, size), (2, size * 0.35), (3, 0.0), (4, 1.0)): r.inputs[i].default_value = q
        link(n.outputs["Distance"], r.inputs[0])
        return r.outputs[0]
    out, em = new("ShaderNodeOutputMaterial"), new("ShaderNodeEmission")
    link(recipe(maths, noise, pits), em.inputs[0]); link(em.outputs[0], out.inputs[0])
    return m

SURFACES = {
    # Plaster laid on with a trowel: a slow swell, long faint strokes and a fine tooth. No pits: in a map that repeats,
    # the eye finds the same pit again every 192px.
    "page": dict(deep=0.42,
        height=lambda m, noise, pits: m("ADD", m("ADD", m("MULTIPLY", noise(11, detail=2, seed=3), 1.3), m("MULTIPLY", noise(30, detail=5, rough=0.6, seed=11), 1.5)),
                                        m("MULTIPLY", noise(6, 30, detail=3, seed=23), 0.8)),
        rough=lambda m, noise, pits: m("ADD", 0.86, m("MULTIPLY", m("SUBTRACT", noise(22, detail=4, seed=41), 0.5), 0.3))),
    # Fired clay: the skin of a glaze, almost flat, a little uneven in how much it shines
    "tile": dict(deep=1.0,
        height=lambda m, noise, pits: m("ADD", m("MULTIPLY", noise(13, detail=1, seed=5), 0.5), m("MULTIPLY", noise(48, detail=3, seed=15), 0.16)),
        rough=lambda m, noise, pits: m("ADD", 0.5, m("MULTIPLY", m("SUBTRACT", noise(16, detail=5, rough=0.65, seed=51), 0.5), 0.6))),
}

def shoot(bpy, s, low, mat, what, size, samples, high=None):
    """Bakes onto `low`: its own material, or what lies on `high` right above it"""
    im = bpy.data.images.new("weft bake", size, size, float_buffer=True, is_data=True)
    if mat:
        low.data.materials.clear(); low.data.materials.append(mat)
    m = low.data.materials[0] if mat else target(bpy)
    if not mat and high:
        low.data.materials.clear(); low.data.materials.append(m)
        high.data.materials.clear(); high.data.materials.append(target(bpy, "weft bake source"))
    node = m.node_tree.nodes.new("ShaderNodeTexImage"); node.image = im
    m.node_tree.nodes.active = node
    s.cycles.samples = samples
    vl = s.view_layers[0]
    for o in s.objects: o.select_set(o in (low, high), view_layer=vl)
    vl.objects.active = low
    s.world.light_settings.distance = 14
    kw = dict(use_selected_to_active=True, cage_extrusion=6, max_ray_distance=12) if high else {}
    bpy.ops.object.bake(type=what, margin=0, use_clear=True, **kw)
    a = np.array(im.pixels[:], dtype=np.float32).reshape(size, size, 4)[..., :3]
    m.node_tree.nodes.remove(node)
    bpy.data.images.remove(im)
    return a[..., 0] if what == "EMIT" else a

def target(bpy, name="weft bake target"):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    return m

# --- Packing. A lossy picture keeps its greys sharp and its colours blurred, so every map is a grey square of its own.

PLANES = [(n, k) for n in ("page", "tile") for k in ("sx", "sy", "ao", "rough")]
RANGE = {"page": dict(s=0.16, ao=(0.97, 1), rough=(0.75, 0.95)), "tile": dict(s=0.08, ao=(0.97, 1), rough=(0.35, 0.65))}

def pack(folder, file, quality=62):
    from PIL import Image
    sheet = np.zeros((SIZE * 2, SIZE * 4))
    for i, (n, k) in enumerate(PLANES):
        a = np.load(os.path.join(folder, f"{n}.npz"))[k][::-1]  # pictures run down, Blender runs up
        lo, hi = (-RANGE[n]["s"], RANGE[n]["s"]) if k[0] == "s" else RANGE[n][k]
        a = -a if k == "sy" else a
        y, x = divmod(i, 4)
        sheet[y * SIZE:(y + 1) * SIZE, x * SIZE:(x + 1) * SIZE] = np.clip((a - lo) / (hi - lo), 0, 1)
    im = Image.fromarray((sheet * 255 + 0.5).astype(np.uint8))
    im.save(file, quality=quality, method=6)
    im.save(os.path.join(folder, "maps.png"))
    print(file, os.path.getsize(file), "bytes")

if __name__ == "__main__":
    pack(sys.argv[1], sys.argv[2], *(int(v) for v in sys.argv[3:4]))
