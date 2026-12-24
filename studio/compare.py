"""
Compares a picture of the app with the Cycles render of the same page, at reading size, and says where they differ and how much.
Also measures what must never get worse: how far the letters stand out, and how well tall words can be told from short ones.
"""
import json, sys
import numpy as np
from PIL import Image
from scipy.ndimage import binary_dilation, gaussian_filter, distance_transform_edt

def lin(a):
    a = np.asarray(a, float) / 255
    return np.where(a <= 0.04045, a / 12.92, ((a + 0.055) / 1.055) ** 2.4)
def luminance(a):
    return lin(a) @ np.array([0.2126, 0.7152, 0.0722])
def lab(a):
    m = np.array([[0.4124, 0.3576, 0.1805], [0.2126, 0.7152, 0.0722], [0.0193, 0.1192, 0.9505]])
    q = lin(a) @ m.T / np.array([0.95047, 1, 1.08883])
    f = np.where(q > 0.008856, np.cbrt(q), 7.787 * q + 16 / 116)
    return np.stack([116 * f[..., 1] - 16, 500 * (f[..., 0] - f[..., 1]), 200 * (f[..., 1] - f[..., 2])], -1)

def picture(p):
    return Image.open(p).convert("RGB") if isinstance(p, str) else p
def reading(p, w, h):
    """As the eye gets it at 30 cm: one CSS px is about the smallest thing it can see there"""
    a = np.asarray(picture(p).resize((w, h), Image.BOX)).astype(float)
    return gaussian_filter(a, (0.5, 0.5, 0))

def raised(d):
    p = d["pane"]
    return [t for t in d["tiles"] if t["z"] > 0 and t["y"] > p["y"] and t["y"] + t["h"] < p["y"] + p["h"] - 20]

def regions(d, shadow):
    """Splits the text into the parts a person would name. `shadow` is the target's own shading, 0 dark to 1 lit, at 1x."""
    h, w = d["h"], d["w"]
    yy, xx = np.mgrid[0:h, 0:w] + 0.5
    out = np.full((h, w), 1e9)
    for t in d["tiles"]:
        if t["z"] <= 0: continue
        r = t["r"]
        qx = np.abs(xx - t["x"] - t["w"] / 2) - t["w"] / 2 + r
        qy = np.abs(yy - t["y"] - t["h"] / 2) - t["h"] / 2 + r
        sd = np.hypot(np.maximum(qx, 0), np.maximum(qy, 0)) + np.minimum(np.maximum(qx, qy), 0) - r
        out = np.where(np.abs(sd) < np.abs(out), sd, out)
    p = d["pane"]
    pane = (xx > p["x"]) & (xx < p["x"] + p["w"]) & (yy > p["y"] + 14) & (yy < p["y"] + p["h"] - 26)
    top, edge = out < -2.5, np.abs(out) <= 2.5
    near = (out > 2.5) & (out <= 9)
    page = out > 9
    dark = shadow < 0.72
    return pane, {
        "tile edges": edge,
        "tile tops in the light": top & ~dark, "tile tops in shadow": top & dark,
        "page beside a tile, lit": near & ~dark, "page beside a tile, in shadow": near & dark,
        "open page, lit": page & ~dark, "open page, in shadow": page & dark,
    }

def difference(app, target, d):
    a, b = reading(app, d["w"], d["h"]), reading(target, d["w"], d["h"])
    return np.linalg.norm(lab(a) - lab(b), axis=-1)

def contrast(bare, letters, d):
    """For every word, and every label on the controls: letter colour against the worst twentieth of what lies right behind and beside it"""
    b = np.asarray(picture(bare)).astype(float)
    l = np.asarray(Image.open(letters).convert("RGBA")).astype(float)
    k = b.shape[1] / d["w"]
    solid = l[..., 3] > 235
    behind = binary_dilation(l[..., 3] > 60, iterations=max(1, round(k)))
    L = luminance(b)
    p = d["pane"]
    def one(x, y, w, h):
        s = np.s_[max(0, int(y * k)):int((y + h) * k), max(0, int(x * k)):int((x + w) * k)]
        if solid[s].sum() < 12: return None
        ink = np.median(luminance(l[s][..., :3][solid[s]]))
        v = L[s][behind[s]]
        back = np.percentile(v, 5 if ink < 0.18 else 95)
        return (max(ink, back) + 0.05) / (min(ink, back) + 0.05)
    words = [c for q in d["words"] if q["y"] > p["y"] + 6 and q["y"] + q["h"] < p["y"] + p["h"] - 26 and (c := one(q["x"], q["y"], q["w"], q["h"]))]
    keys = {i: c for i, q in enumerate(d["things"]) if q["kind"] in ("key", "clay", "trough") and not q.get("off") and (c := one(q["x"], q["y"], q["w"], q["h"]))}
    return words, keys

def rank(v):
    v = np.asarray(v, float); o = np.argsort(v); r = np.empty(len(v)); r[o] = np.arange(len(v)); return r
def heights(bare, d):
    """
    What a reader can go by: how light the tile is, how strong its coloured edge, how dark and how far its shadow. Each on
    its own as a rank correlation with the true height, then together: how often two words at least 1 nat apart are put
    in the right order by the best straight-line reading of all the cues, never tested on the words it was fitted to.
    """
    a = reading(bare, d["w"], d["h"])
    q = lab(a)
    T = raised(d)
    p = d["pane"]
    ground = np.median(q[int(p["y"] + p["h"] * 0.3):int(p["y"] + p["h"] * 0.9), 2:12].reshape(-1, 3), 0)
    F, z = [], []
    for t in T:
        x0, y0, x1, y1 = t["x"], t["y"], t["x"] + t["w"], t["y"] + t["h"]
        if t["w"] < 12: continue
        clip = lambda u, v, m, n: q[max(0, int(v)):max(0, int(n)), max(0, int(u)):max(0, int(m))].reshape(-1, 3)
        top = clip(x0 + 3, y0 + 3, x1 - 3, y1 - 3)
        lip = np.concatenate([clip(x0, y0 - 2, x1, y0 + 2), clip(x0 - 2, y0, x0 + 2, y1)])
        low = clip(x0 + 6, y1 + 1, x1 + 6, y1 + 7)
        F.append([np.percentile(top[:, 0], 70), np.percentile(np.hypot(lip[:, 1] - ground[1], lip[:, 2] - ground[2]), 70), ground[0] - np.percentile(low[:, 0], 40) if len(low) else 0])
        z.append(t["z"])
    F, z = np.array(F), np.array(z)
    each = [np.corrcoef(rank(F[:, i]), rank(z))[0, 1] for i in range(3)]
    X = np.c_[(F - F.mean(0)) / (F.std(0) + 1e-9), np.ones(len(F))]
    guess = np.empty(len(z))
    for i in range(len(z)):
        m = np.arange(len(z)) != i
        guess[i] = X[i] @ np.linalg.lstsq(X[m].T @ X[m] + 0.3 * np.eye(4), X[m].T @ z[m], rcond=None)[0]
    pairs = [(i, j) for i in range(len(z)) for j in range(i) if abs(z[i] - z[j]) >= 5.44]
    right = np.mean([(guess[i] > guess[j]) == (z[i] > z[j]) for i, j in pairs])
    return dict(lightness=each[0], edge=each[1], shadow=each[2], pairs=right, n=len(z))

if __name__ == "__main__":
    cap, target, shade = sys.argv[1:4]  # stem of the capture, the composed target, and the grey shading render or -
    d = json.load(open(cap + ".json"))
    e = difference(cap + "-app.png", target, d)
    s = np.asarray(picture(shade).convert("L").resize((d["w"], d["h"]), Image.BOX)).astype(float)
    s = lin(s) if shade != "-" else np.ones_like(e)
    s = s / np.percentile(s, 90)
    pane, parts = regions(d, s)
    print(f"{cap.split('/')[-1]}: text {e[pane].mean():.2f}")
    total = e[pane].sum()
    for n, m in sorted(parts.items(), key=lambda q: -e[pane & q[1]].sum()):
        m = m & pane
        if m.sum(): print(f"   {n:32s} {e[m].sum() / total:5.0%} of the difference, {e[m].mean():5.2f} on {m.sum() / pane.sum():4.0%} of the text")
    words, keys = contrast(cap + "-bare.png", cap + "-letters.png", d)
    print(f"   letters: worst {min(words):.2f}:1, median {np.median(words):.2f}:1 of {len(words)}; labels worst {min(keys.values()):.2f}:1")
    print("   height:", {k: round(float(v), 3) for k, v in heights(cap + "-bare.png", d).items()})
