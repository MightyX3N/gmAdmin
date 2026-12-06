"""Turns the draw operations recorded by env.lua into a PNG screenshot."""
import json, sys, os
from PIL import Image, ImageDraw
sys.path.insert(0, os.path.dirname(__file__))
from measure import load

ADDON = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..", "gmod", "gmadmin")
fonts, textures = {}, {}

def font(name, size, weight):
    key = (name, size, weight)
    if key not in fonts:
        fonts[key] = load(name, size, weight)
    return fonts[key]

def texture(path, w, h):
    if path in ("vgui/gradient-u", "vgui/gradient-d"):
        img = Image.new("RGBA", (1, 256))
        for y in range(256):
            a = y if path == "vgui/gradient-u" else 255 - y  # -u: solid at the bottom, -d: solid at the top
            img.putpixel((0, y), (255, 255, 255, a))
        return img
    if path not in textures:
        textures[path] = Image.open(os.path.join(ADDON, "materials", path)).convert("RGBA")
    return textures[path]

def background(w, h):
    img = Image.new("RGBA", (w, h))
    d = ImageDraw.Draw(img)
    for y in range(h):
        if y < h * 0.55:
            t = y / (h * 0.55)
            c = (int(120 + 60 * t), int(170 + 40 * t), int(225 + 15 * t), 255)
        else:
            t = (y - h * 0.55) / (h * 0.45)
            c = (int(96 - 30 * t), int(104 - 30 * t), int(92 - 30 * t), 255)
        d.line([(0, y), (w, y)], fill=c)
    # a few "buildings"
    d.rectangle([w * 0.62, h * 0.12, w * 0.75, h * 0.55], fill=(88, 92, 100, 255))
    d.rectangle([w * 0.2, h * 0.3, w * 0.3, h * 0.55], fill=(120, 116, 108, 255))
    return img

def main(src, out):
    data = json.load(open(src))
    W, H = data["w"], data["h"]
    canvas = background(W, H)
    clip = None
    for op in data["ops"]:
        kind = op[0]
        if kind == "scissor":
            clip = (op[2], op[3], op[4], op[5]) if op[1] else None
            continue
        layer_box, layer = None, None
        if kind in ("rect", "rbox", "orect"):
            if kind == "rbox":
                _, r, x, y, w, h, col = op
            elif kind == "rect":
                _, x, y, w, h, col = op
                r = 0
            else:
                _, x, y, w, h, t, col = op
            x, y, w, h = round(x), round(y), round(w), round(h)
            if w <= 0 or h <= 0:
                continue
            layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
            d = ImageDraw.Draw(layer)
            fill = tuple(int(c) for c in col[:3]) + (int(col[3]),)
            if kind == "orect":
                d.rectangle([0, 0, w - 1, h - 1], outline=fill, width=t)
            elif r > 0:
                d.rounded_rectangle([0, 0, w - 1, h - 1], radius=min(r, w // 2, h // 2), fill=fill)
            else:
                d.rectangle([0, 0, w - 1, h - 1], fill=fill)
            layer_box = (x, y)
        elif kind == "text":
            _, text, fname, size, weight, x, y, col = op
            if not text:
                continue
            f = font(fname, size, weight)
            tw = int(f.getlength(text)) + 4
            layer = Image.new("RGBA", (tw, size + 4), (0, 0, 0, 0))
            ImageDraw.Draw(layer).text((0, 0), text, font=f, fill=tuple(int(c) for c in col[:3]) + (int(col[3]),), anchor="la")
            layer_box = (round(x), round(y))
        elif kind == "tex":
            _, path, x, y, w, h, u0, v0, u1, v1, col = op
            w, h = round(w), round(h)
            if w <= 0 or h <= 0:
                continue
            tex = texture(path, w, h)
            tw, th = tex.size
            crop = tex.crop((round(u0 * tw), round(v0 * th), round(u1 * tw), round(v1 * th))).resize((w, h), Image.LANCZOS)
            r_, g_, b_, a_ = crop.split()
            tint = [int(c) for c in col]
            r_ = r_.point(lambda v: v * tint[0] // 255)
            g_ = g_.point(lambda v: v * tint[1] // 255)
            b_ = b_.point(lambda v: v * tint[2] // 255)
            a_ = a_.point(lambda v: v * tint[3] // 255)
            layer = Image.merge("RGBA", (r_, g_, b_, a_))
            layer_box = (round(x), round(y))
        elif kind == "poly":
            _, pts, col = op
            xs, ys = pts[0::2], pts[1::2]
            minx, miny = int(min(xs)), int(min(ys))
            w, h = int(max(xs)) - minx + 2, int(max(ys)) - miny + 2
            layer = Image.new("RGBA", (w, h), (0, 0, 0, 0))
            ImageDraw.Draw(layer).polygon([(px - minx, py - miny) for px, py in zip(xs, ys)], fill=tuple(int(c) for c in col[:3]) + (int(col[3]),))
            layer_box = (minx, miny)
        if layer is None:
            continue
        lx, ly = layer_box
        # clip
        x1, y1, x2, y2 = lx, ly, lx + layer.width, ly + layer.height
        cx1, cy1, cx2, cy2 = (0, 0, W, H) if clip is None else clip
        cx1, cy1 = max(cx1, 0), max(cy1, 0)
        cx2, cy2 = min(cx2, W), min(cy2, H)
        ix1, iy1, ix2, iy2 = max(x1, cx1), max(y1, cy1), min(x2, cx2), min(y2, cy2)
        if ix1 >= ix2 or iy1 >= iy2:
            continue
        part = layer.crop((ix1 - lx, iy1 - ly, ix2 - lx, iy2 - ly))
        canvas.alpha_composite(part, (int(ix1), int(iy1)))
    canvas.convert("RGB").save(out)

if __name__ == "__main__":
    main(sys.argv[1], sys.argv[2])
