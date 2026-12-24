"""
Puts today's version, the new one and the Cycles target side by side, with a name on each.
  python3 studio/sides.py <captures before> <captures after> <folder with t-*.png> <out>
"""
import json, os, sys
from PIL import Image, ImageDraw, ImageFont

FONT = "/System/Library/Fonts/Avenir Next.ttc"
INK, BACK = (225, 228, 232), (12, 13, 15)
def font(n): return ImageFont.truetype(FONT, n, index=2)

def sides(pictures, out, across):
    """`pictures` is [(name, picture)]; a narrow page goes side by side, a wide one goes below"""
    w, h = pictures[0][1].size
    n, bar, gap = len(pictures), 58, 14
    im = Image.new("RGB", (w * n + gap * (n - 1), h + bar) if across else (w, (h + bar) * n), BACK)
    d = ImageDraw.Draw(im)
    for i, (name, p) in enumerate(pictures):
        x, y = (i * (w + gap), 0) if across else (0, i * (h + bar))
        d.text((x + 24, y + 11), name, font=font(28), fill=INK)
        im.paste(p, (x, y + bar))
    im.save(out)

# Where today's controls and tiles part from the family, on the sheet of parts: (kind, which one of them, what is wrong)
MARKS = [
    ("tile", 6, "Edge: colour is a blur around the tile, not a glazed rim"), ("tile", 3, "Material: blotchy skin"), ("tile", 9, "Shadow: ragged where two meet"),
    ("key", 1, "Shadow: too short and too soft for its thickness"), ("clay", 0, "Thickness: the main key floats instead of standing"),
    ("trough", 1, "Edge: no light on the far lip of the groove"), ("switch", 0, "Shadow: hardly any from the ball on its floor"),
    ("slider", 0, "Material: a wide painted band, not a cord in a groove"), ("cube", 5, "Edge: the colour glows outside, as on the tiles"),
    ("cord", 0, "Thickness: branches lie across the trunk"), ("peg", 0, "Shadow: too short for a ball"),
]
def marked(folder, theme):
    im = Image.open(os.path.join(folder, f"sheet-{theme}-app.png")).convert("RGB")
    page = json.load(open(os.path.join(folder, f"sheet-{theme}.json")))
    d = ImageDraw.Draw(im)
    for n, (kind, i, _) in enumerate(MARKS, 1):
        if kind == "tile":
            o = page["tiles"][min(i, len(page["tiles"]) - 1)]
            x, y = o["x"] + o["w"], o["y"]
        elif kind in ("cord", "peg"):
            o = [r for r in page["rail"] if r["what"] == kind][i]
            x, y = o["points"][len(o["points"]) // 2] if kind == "cord" else (o["x"] + 8, o["y"] - 8)
        else:
            o = [q for q in page["things"] if q["kind"] == kind][i]
            x, y = o["x"] + o["w"], o["y"]
        x, y, r = 2 * x, 2 * y, 17
        d.ellipse((x - r, y - r, x + r, y + r), fill=(255, 214, 64), outline=(20, 20, 20), width=2)
        d.text((x, y), str(n), font=font(22), fill=(20, 20, 20), anchor="mm")
    legend = Image.new("RGB", (im.width, 40 * ((len(MARKS) + 1) // 2) + 24), BACK)
    d = ImageDraw.Draw(legend)
    for n, (*_, said) in enumerate(MARKS):
        d.text((30 + (n % 2) * im.width // 2, 12 + 40 * (n // 2)), f"{n + 1}  {said}", font=font(25), fill=INK)
    return im, legend

if __name__ == "__main__":
    before, after, target, out = sys.argv[1:]
    app = lambda f, k: Image.open(os.path.join(f, k + "-app.png")).convert("RGB")
    goal = lambda k: Image.open(os.path.join(target, f"t-{k}.png")).convert("RGB")
    os.makedirs(out, exist_ok=True)
    for theme in ("dark", "light"):
        for size in ("open", "closed"):
            k = f"{size}-{theme}"
            sides([("Before (live today)", app(before, k)), ("After (this branch)", app(after, k)), ("Target (Cycles)", goal(k).resize(app(after, k).size))], os.path.join(out, f"{k}.png"), size == "closed")
        im, legend = marked(before, theme)
        k = f"sheet-{theme}"
        rows = [("Before (live today), with what differs from the family", im), ("Target (Cycles)", goal(k).resize(im.size)), ("After (this branch)", app(after, k))]
        path = os.path.join(out, f"{k}.png")
        sides(rows, path, False)
        a = Image.open(path)
        b = Image.new("RGB", (a.width, a.height + legend.height), BACK)
        first = 58 + im.height
        b.paste(a.crop((0, 0, a.width, first)), (0, 0)); b.paste(legend, (0, first)); b.paste(a.crop((0, first, a.width, a.height)), (0, first + legend.height))
        b.save(path)
