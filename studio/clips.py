"""
Lays the app's own letters over the frames of motion.py and makes the clips: once at full speed, then at a quarter of it.
A pair of a restrained and a bold clip also becomes one film, <moment>.mp4, with the bold one below.
  python3 studio/clips.py <captures> <frames> <out> [names]
"""
import os, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFont
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import moments as M

GROUND = np.array((0x25, 0x28, 0x2C), float)
HINGE = 475.5
FONT = "/System/Library/Fonts/Avenir Next.ttc"

class Letters:
    def __init__(self, folder, view, scale):
        self.folder, self.view, self.k, self.sheets = folder, view, scale, {}
        self.w, self.h = int(view[2] * scale), int(view[3] * scale)
    def sheet(self, page):
        if page not in self.sheets:
            im = Image.open(os.path.join(self.folder, page + "-letters.png")).convert("RGBA")
            a = np.asarray(im).astype(np.float32) / 255
            a[..., :3] *= a[..., 3:]
            # from 2x to the size of the clip, premultiplied so that no edge turns dark
            size = (round(im.width / 2 * self.k), round(im.height / 2 * self.k))
            self.sheets[page] = np.stack([np.asarray(Image.fromarray(a[..., c]).resize(size, Image.LANCZOS)) for c in range(4)], -1).clip(0, 1)
        return self.sheets[page]
    def lay(self, layers, fold):
        """One premultiplied picture of all layers, as large as the page"""
        k, out = self.k, None
        for l in layers:
            s = self.sheet(l["page"])
            if out is None:
                out = np.zeros_like(s)
            areas = l["only"] or [[0, 0, s.shape[1] / k, s.shape[0] / k]]
            src = s
            if l["less"]:
                src = s.copy()
                for x, y, w, h in l["less"]:
                    src[max(0, round(y * k)):max(0, round((y + h) * k)), max(0, round(x * k)):max(0, round((x + w) * k))] = 0
            for x, y, w, h in areas:
                x0, y0, x1, y1 = max(0, round(x * k)), max(0, round(y * k)), min(s.shape[1], round((x + w) * k)), min(s.shape[0], round((y + h) * k))
                dx, dy = round(l["dx"] * k), round(l["dy"] * k)
                cut = (max(0, -(x0 + dx)), max(0, -(y0 + dy)), max(0, x1 + dx - s.shape[1]), max(0, y1 + dy - s.shape[0]))
                x0, y0, x1, y1 = x0 + cut[0], y0 + cut[1], x1 - cut[2], y1 - cut[3]
                if x1 <= x0 or y1 <= y0:
                    continue
                p = src[y0:y1, x0:x1] * l["alpha"]
                q = out[y0 + dy:y1 + dy, x0 + dx:x1 + dx]
                q[:] = p + q * (1 - p[..., 3:])
        if fold:  # the right half turns with its leaf
            hx = round(HINGE * k)
            wide = max(1, round((out.shape[1] - hx) * np.cos(np.radians(fold))))
            leaf = np.stack([np.asarray(Image.fromarray(out[:, hx:, c].copy()).resize((wide, out.shape[0]), Image.BOX)) for c in range(4)], -1)
            out[:, hx:] = 0
            out[:, hx:hx + wide] = leaf
        return out

def compose(L, picture, mixes, fold, pane):
    a = np.asarray(Image.open(picture).convert("RGB")).astype(np.float32)
    x0, y0, w, h = L.view
    k = L.k
    yy = (np.arange(a.shape[0]) + 0.5) / k + y0
    xx = (np.arange(a.shape[1]) + 0.5) / k + x0
    text = sum(m * L.lay(layers, fold) for m, layers in mixes if m > 0)
    full = np.zeros((a.shape[0], a.shape[1], 4), np.float32)
    ox, oy = round(-x0 * k), round(-y0 * k)
    sx, sy, tx, ty = max(0, -ox), max(0, -oy), max(0, ox), max(0, oy)
    hh, ww = min(full.shape[0] - ty, text.shape[0] - sy), min(full.shape[1] - tx, text.shape[1] - sx)
    full[ty:ty + hh, tx:tx + ww] = text[sy:sy + hh, sx:sx + ww]
    a = a * (1 - full[..., 3:]) + full[..., :3] * 255
    top, bottom = pane["y"], pane["y"] + pane["h"]
    fade = np.maximum(np.clip(1 - (yy - top) / 14, 0, 1) * (yy >= top), np.clip(1 - (bottom - yy) / 26, 0, 1) * (yy <= bottom + 6))
    across = (xx >= 0) & (xx <= pane["w"])
    f = (fade[:, None] * across[None, :])[..., None]
    return np.clip(a * (1 - f) + GROUND * f + 0.5, 0, 255).astype(np.uint8)

def clip(folder, frames, out, name):
    m, states, order = M.frames(folder, name)
    L = Letters(folder, m["view"], m["scale"])
    pane = M.Page(folder, "open-dark").d["pane"]
    done, pictures = {}, []
    for i, mixes, fold in order:
        key = (i, repr(mixes))
        if key not in done:
            done[key] = compose(L, os.path.join(frames, name, f"{i:03d}.png"), mixes, fold, pane)
        pictures.append(done[key])
    # Both versions of a moment last equally long, so that they can run together
    moment, how = name.split("-")
    longest = max(int(M.MOMENTS[moment](folder, b)["long"] * M.FPS / 1000) for b in (False, True))
    pictures += pictures[-1:] * (longest - len(pictures))
    font = ImageFont.truetype(FONT, 22, index=2)
    def said(p, words):
        h, w = p.shape[:2]
        im = Image.new("RGB", (w // 2 * 2, (h + 44) // 2 * 2), (16, 17, 19))
        im.paste(Image.fromarray(p), (0, 44))
        ImageDraw.Draw(im).text((16, 8), words, font=font, fill=(214, 217, 222))
        return im
    how = how.capitalize()
    fast, slow = [said(p, f"{how}, real speed") for p in pictures], [said(p, f"{how}, a quarter of the speed") for p in pictures]
    # Skip most of the waiting before it starts when slow
    film = fast + [fast[-1]] * 25 + [q for q in slow[12:] for _ in range(4)] + [slow[-1]] * 40
    os.makedirs(out, exist_ok=True)
    path = os.path.join(out, name + ".mp4")
    w, h = film[0].size
    f = subprocess.Popen(["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{w}x{h}", "-r", str(M.FPS), "-i", "-", "-c:v", "libx264", "-crf", "17", "-preset", "medium", "-pix_fmt", "yuv420p", "-movflags", "+faststart", path], stdin=subprocess.PIPE)
    for q in film:
        f.stdin.write(q.tobytes())
    f.stdin.close()
    f.wait()
    print(name, f"{len(pictures)} frames, {len(film) / M.FPS:.1f} s, {os.path.getsize(path) // 1024} KB")
    return path

if __name__ == "__main__":
    folder, frames, out, *names = sys.argv[1:]
    names = names or [f"{m}-{h}" for m in M.MOMENTS for h in ("restrained", "bold")]
    for n in names:
        clip(folder, frames, out, n)
    for m in M.MOMENTS:
        if {f"{m}-restrained", f"{m}-bold"} <= set(names):
            two = [a for h in ("restrained", "bold") for a in ("-i", os.path.join(out, f"{m}-{h}.mp4"))]
            subprocess.run(["ffmpeg", "-y", "-loglevel", "error", *two, "-filter_complex", "vstack", "-c:v", "libx264", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart", os.path.join(out, m + ".mp4")], check=True)
