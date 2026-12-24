"""Lays the app's own letters, and the way its page slips under the controls, over a render: only the relief is left to differ."""
import json, sys
import numpy as np
from PIL import Image

GROUND = {"dark": (0x25, 0x28, 0x2C), "light": (0xD8, 0xD7, 0xD7)}

def compose(render, letters, page, theme, out=None, plate=None):
    """`plate` is the same page without the raised words. Outside the text it is what shows, as the app cuts the text off there."""
    a = np.asarray(Image.open(render).convert("RGB")).astype(float) if isinstance(render, str) else render
    h, w = a.shape[:2]
    d = json.load(open(page)) if isinstance(page, str) else page
    k = w / d["w"]
    l = Image.open(letters).convert("RGBA") if isinstance(letters, str) else letters
    if l.size != (w, h):
        l = l.resize((w, h), Image.LANCZOS)
    l = np.asarray(l).astype(float)
    al = l[..., 3:] / 255
    if d.get("sheet"):
        im = Image.fromarray(np.clip(a * (1 - al) + l[..., :3] * al + 0.5, 0, 255).astype(np.uint8))
        if out:
            im.save(out)
        return im
    p = d["pane"]
    ground = np.array(GROUND[theme], float)
    if plate is not None:
        b = np.asarray(Image.open(plate).convert("RGB")).astype(float) if isinstance(plate, str) else plate
        x0, y0, x1, y1 = (int(round(v * k)) for v in (p["x"], p["y"], p["x"] + p["w"], p["y"] + p["h"]))
        c = b.copy()
        c[y0:y1, x0:x1] = a[y0:y1, x0:x1]
        a = c
        ground = b
    a = a * (1 - al) + l[..., :3] * al
    y = (np.arange(h) + 0.5) / k
    fade = np.maximum(np.clip(1 - (y - p["y"]) / 14, 0, 1) * (y >= p["y"]), np.clip(1 - (p["y"] + p["h"] - y) / 26, 0, 1) * (y <= p["y"] + p["h"]))
    x = (np.arange(w) + 0.5) / k
    f = (fade[:, None] * ((x >= p["x"]) & (x <= p["x"] + p["w"]))[None, :])[..., None]
    a = a * (1 - f) + ground * f
    im = Image.fromarray(np.clip(a + 0.5, 0, 255).astype(np.uint8))
    if out:
        im.save(out)
    return im

if __name__ == "__main__":
    render, plate, stem, theme, out = sys.argv[1:]
    compose(render, f"{stem}-letters.png", f"{stem}.json", theme, out, plate)
