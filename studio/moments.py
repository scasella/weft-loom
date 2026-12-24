"""
Four moments in Weft, each in a restrained and a bold version, as plain arithmetic: what lies where after t milliseconds.
motion.py builds and renders it in Blender, clips.py lays the app's own letters over it. Nothing here is in the app.
"""
import json, math, os

def clamp(t): return max(0.0, min(1.0, t))
def part(t, start, long): return clamp((t - start) / long)
def out(t): return 1 - (1 - t) ** 3
def into(t): return t * t
def both(t): return t * t * (3 - 2 * t)
def spring(t): return 1 - math.exp(-5.5 * t) * math.cos(8.5 * t) if t < 1 else 1.0
def mix(a, b, t): return a + (b - a) * t
def middle(o): return o["x"] + o["w"] / 2, o["y"] + o["h"] / 2
def holds(tile, word):
    x, y = middle(word)
    return tile["x"] - 1 <= x <= tile["x"] + tile["w"] + 1 and tile["y"] <= y <= tile["y"] + tile["h"]

class Page:
    def __init__(self, folder, name):
        self.name = name
        d = json.load(open(os.path.join(folder, name + ".json")))
        self.d, self.words, self.things = d, d["words"], d["things"]
        self.rail = [r for r in d["rail"] if r["what"] != "view"]
        p = d["pane"]
        self.tiles = [t for t in d["tiles"] if p["y"] - 40 < t["y"] < p["y"] + p["h"] - 8]
        for i, w in enumerate(self.words):
            w["i"] = i
        for t in self.tiles:
            t["word"] = next((w["i"] for w in self.words if holds(t, w)), None)

def tile(t, z, **more):
    return dict(x=t["x"], y=t["y"], w=t["w"], h=t["h"], r=t["r"], colour=t["colour"], tint=t["tint"], z=round(z, 2), lift=0.0) | more
def box(o, pad=0): return [o["x"] - pad, o["y"] - 2, o["w"] + 2 * pad, o["h"] + 4]
def letters(page, only=None, less=None, alpha=1.0, dx=0.0, dy=0.0):
    return dict(page=page.name, only=only, less=less, alpha=round(alpha, 3), dx=round(dx, 2), dy=round(dy, 2))

def word(folder, bold):
    """The model writes on: "beneath the water." One word is a surprise, one is not."""
    a = Page(folder, "open-dark")
    new = next(i for i, w in enumerate(a.words) if w["text"] == "beneath")
    came = {new + k: 300 + 380 * k for k in range(4)}
    rows = [t for t in a.tiles if t["y"] < 262]
    below = [0, 262, 476, 330]
    def at(t):
        tiles, say = [], [letters(a, less=[below, [476, 0, 480, 590], *(box(a.words[i]) for i in came)])]
        for q in rows:
            i, z = q["word"], q["z"]
            if i in came:
                since = t - came[i]
                if since < 0:
                    continue
                if not bold:
                    # Always at the same speed, so a surprise takes longer
                    tiles.append(tile(q, z * out(clamp(since / (90 + 5 * z)))))
                elif since < 170:
                    tiles.append(tile(q, 7, lift=round(95 * (1 - into(since / 170)), 2)))
                else:
                    tiles.append(tile(q, max(1.0, 7 + (z - 7) * spring(clamp((since - 170) / 520)))))
                continue
            if bold and z > 0:
                for j, start in came.items():
                    hit = next((o for o in rows if o["word"] == j), None)
                    s = t - start - 170
                    if hit and 0 < s < 450:
                        away = math.dist(middle(q), middle(hit))
                        z += 5 * math.exp(-away / 70) * math.sin(-s / 34) * (1 - s / 450)
                z = max(0.6, z)
            tiles.append(tile(q, z))
        for i, start in came.items():
            if t >= start:
                say.append(letters(a, only=[box(a.words[i])], alpha=part(t, start, 120) if bold else 1))
        return dict(tiles=tiles, things=[], rail=[], letters=[[1, say]])
    return dict(view=[0, 56, 476, 236], scale=2.4, long=2300 if bold else 2050, at=at)

def branch(folder, bold):
    """From the trunk to the branch that leaves it first. The words both share do not move."""
    a, b = Page(folder, "open-dark"), Page(folder, "branch-dark")
    same = next(i for i, (p, q) in enumerate(zip(a.words, b.words)) if (p["text"], p["x"], p["y"]) != (q["text"], q["x"], q["y"]))
    fork = a.words[same]
    after = lambda w: w is not None and w >= same
    last_a, last_b = (max(t["word"] or 0 for t in q.tiles) - same + 1 for q in (a, b))
    left = [0, 0, 476, 590]
    rest = lambda p: [box(w) for w in p.words if w["i"] >= same]
    # What comes after the fork, as areas: the rest of its line, and the lines below
    tail = [[fork["x"] - 3, fork["y"] - 4, 476 - fork["x"], fork["h"] + 8], [0, fork["y"] + fork["h"] + 4, 476, 490 - fork["y"] - fork["h"] - 4]]
    old = [r["points"] for r in a.rail if r["what"] == "live"]
    new = [r["points"] for r in b.rail if r["what"] == "live"]
    trunk = max((p for l in old for p in l), key=lambda p: p[1])
    line = max(new, key=lambda l: max(p[0] for p in l))
    line = [p for p in line if abs(p[0] - trunk[0]) > 0.5]
    if line and line[0][0] > line[-1][0]:
        line = line[::-1]
    way = [trunk] + [[trunk[0], y] for y in range(int(trunk[1]) - 3, int(line[0][1]) - 1, -3)] + line
    def along(k):
        i = k * (len(way) - 1)
        j = min(int(i), len(way) - 2)
        return [mix(p, q, i - j) for p, q in zip(way[j], way[j + 1])]
    def at(t):
        tiles, say = [], []
        ran = part(t, 300, 420)
        turned = t >= (720 if bold else 340)
        for q in a.tiles:
            if not after(q["word"]):
                tiles.append(tile(q, q["z"]))
                continue
            if bold:  # taken back from the end to the fork
                k = part(t, 300 + 330 * (1 - (q["word"] - same) / last_a), 130)
            else:
                k = part(t, 300, 110)
            if k < 1:
                tiles.append(tile(q, q["z"] * (1 - into(k))))
        for q in b.tiles:
            if after(q["word"]):
                k = spring(part(t, 740 + 420 * (q["word"] - same) / last_b, 460)) if bold else out(part(t, 400, 230))
                if k > 0:
                    tiles.append(tile(q, q["z"] * k))
        gone = part(t, 300, 420) if bold else part(t, 300, 90)
        say = [letters(a, only=[left], less=tail)]
        if gone < 1:
            if bold:
                say += [letters(a, only=[box(w)], alpha=1 - part(t, 300 + 330 * (1 - (w["i"] - same) / last_a), 110)) for w in a.words if after(w["i"]) and w["y"] < 480]
            else:
                say.append(letters(a, only=tail, alpha=1 - gone))
        if bold:
            say += [letters(b, only=[box(w)], alpha=part(t, 740 + 420 * (w["i"] - same) / last_b, 110)) for w in b.words if after(w["i"]) and w["y"] < 480]
        else:
            say.append(letters(b, only=tail, alpha=part(t, 390, 90)))
        now = b if turned else a
        say.append(letters(now, only=[[476, 0, 480, 590]]))
        rail = list(now.rail)
        if bold and 0 < ran < 1:
            x, y = along(both(ran))
            rail.append(dict(what="bead", x=round(x, 2), y=round(y, 2)))
        return dict(tiles=tiles, things=now.things, rail=rail, letters=[[1, [q for q in say if q["alpha"] > 0]]])
    return dict(view=[0, 0, 951, 585], scale=1.25, long=2350 if bold else 1450, at=at)

def lens(folder, bold):
    """From Surprise to Fork-Finder: the same words, another question, so other words stand up."""
    a, b = Page(folder, "open-dark"), Page(folder, "fork-finder-dark")
    pairs = {}
    for k, p in enumerate((a, b)):
        for t in p.tiles:
            pairs.setdefault((round(t["x"]), round(t["y"])), [None, None])[k] = t
    key = lambda p: next(o for o in p.things if o["kind"] == "key" and o["y"] < 45 and o["x"] > 476)
    ka, kb = key(a), key(b)
    press = middle(kb)
    def at(t):
        tiles = []
        for p, q in pairs.values():
            one = p or q
            za, zb = (p["z"] if p else 0), (q["z"] if q else 0)
            ca, cb = (p or q)["colour"], (q or p)["colour"]
            if za < 0 or zb < 0:
                if za < 0: tiles.append(tile(one, za))
                continue
            if bold:
                start = 300 + math.dist(middle(one), press) / 1.15
                down, up = part(t, start, 110), part(t, start + 110, 460)
                z = za * (1 - into(down)) if down < 1 else zb * spring(up) if up > 0 else 0
                colour = ca if down < 1 else cb
            else:
                k = both(part(t, 300, 220))
                z, colour = mix(za, zb, k), [mix(x, y, k) for x, y in zip(ca, cb)]
            if z > 0.3:
                tiles.append(tile(one, z, colour=[round(v, 3) for v in colour]))
        k = (spring if bold else out)(part(t, 300, 380 if bold else 170))
        now = b if t >= 380 else a
        slide = dict(ka, x=round(mix(ka["x"], kb["x"], k), 2), w=round(mix(ka["w"], kb["w"], k), 2))
        things = [slide if o in (ka, kb) else o for o in now.things]
        return dict(tiles=tiles, things=things, rail=a.rail, letters=[[1, [letters(now)]]])
    return dict(view=[0, 0, 951, 585], scale=1.25, long=2300 if bold else 1350, at=at)

def duo(folder, bold):
    """The phone opens. The opening itself is your hand, and the same in both; what the page does about it is not."""
    a, b = Page(folder, "closed-dark"), Page(folder, "open-dark")
    start = {t["word"]: t for t in a.tiles}
    bottom = b.d["pane"]["y"] + b.d["pane"]["h"]
    long = lambda pts: sum(math.dist(p, q) for p, q in zip(pts, pts[1:]))
    def grown(k):
        """The rail grows downward from its root"""
        ys = [p[1] for r in b.rail if "points" in r for p in r["points"]]
        edge = mix(min(ys), max(ys) + 12, k)
        done = []
        for r in b.rail:
            if "points" in r:
                pts = [p for p in r["points"] if p[1] <= edge]
                if len(pts) > 1:
                    done.append(dict(r, points=pts))
            elif r["y"] <= edge:
                done.append(dict(r, r=round(r["r"] * out(clamp((edge - r["y"]) / 12)), 2)))
        return done
    def at(t):
        fold = 78 * (1 - both(part(t, 300, 640)))
        tiles, say = [], [letters(b, only=[[476, 0, 480, 590]])]
        if not bold:
            k = out(part(t, 800, 260))
            tiles = [tile(q, q["z"] * (k if q["z"] > 0 else 1)) for q in b.tiles]
            tiles = [q for q in tiles if abs(q["z"]) > 0.3]
            say.append(letters(b, only=[[0, 0, 476, 590]]))
            rail, sun = b.rail, 0
        else:
            sun = 40 * (1 - both(part(t, 300, 900)))
            rail = grown(both(part(t, 820, 620)))
            say.append(letters(b, only=[[0, 0, 476, 590]], less=[[x, y, w, min(h, bottom - y)] for x, y, w, h in map(box, b.words) if y < bottom]))
            moved = {}
            for w in b.words:
                v = a.words[w["i"]]
                k = both(part(t, 640 + 0.55 * max(0, w["y"] - 60), 420))
                dx, dy = (v["x"] - w["x"]) * (1 - k), (v["y"] - w["y"]) * (1 - k)
                moved[w["i"]] = (dx, dy, math.sin(math.pi * k) * (1 if abs(v["x"] - w["x"]) + abs(v["y"] - w["y"]) > 1 else 0))
                if w["y"] < bottom and w["y"] + dy < bottom:
                    say.append(letters(b, only=[box(w)], dx=dx, dy=dy))
            for q in b.tiles:
                dx, dy, high = moved.get(q["word"], (0, 0, 0))
                if q["y"] + dy < bottom - 8:
                    tiles.append(tile(q, q["z"], x=round(q["x"] + dx, 2), y=round(q["y"] + dy, 2), lift=round(26 * high, 2)))
        return dict(tiles=tiles, things=b.things, rail=rail, fold=round(fold, 2), sun=round(sun, 2), letters=[[1, say]])
    return dict(view=[-24, -24, 1000, 634], scale=1.2, long=2300 if bold else 1750, at=at)

MOMENTS = dict(word=word, branch=branch, lens=lens, duo=duo)
FPS = 60

def frames(folder, name):
    """Every frame of a clip, and the same frame only once"""
    moment, how = name.split("-")
    m = MOMENTS[moment](folder, how == "bold")
    seen, order, states = {}, [], []
    for i in range(int(m["long"] * FPS / 1000)):
        s = m["at"](i * 1000 / FPS)
        solid = json.dumps({k: v for k, v in s.items() if k != "letters"}, sort_keys=True)
        if solid not in seen:
            seen[solid] = len(states)
            states.append(s)
        order.append((seen[solid], s["letters"], s.get("fold", 0)))
    return m, states, order
