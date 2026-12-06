"""Glyph advances for a GMod font, the way Source sizes it: size = full line height (ascent+descent)."""
import json, sys
from PIL import ImageFont

import os
FONTS = {
    # Roboto variable font (weight axis), and any monospace font
    "Roboto": os.environ.get("ROBOTO_TTF", "/usr/share/fonts/truetype/google-fonts/ofl/roboto/Roboto[wdth,wght].ttf"),
    "Courier New": os.environ.get("MONO_TTF", "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf"),
}

def load(name, size, weight):
    path = FONTS.get(name, FONTS["Roboto"])
    probe = ImageFont.truetype(path, 100)
    asc, desc = probe.getmetrics()
    em = max(1, round(size * 100 / (asc + desc)))
    f = ImageFont.truetype(path, em, layout_engine=ImageFont.Layout.BASIC)
    try:
        f.set_variation_by_axes([weight, 100])
    except Exception:
        pass
    return f

if __name__ == "__main__":
    name, size, weight = sys.argv[1], int(sys.argv[2]), int(sys.argv[3])
    f = load(name, size, weight)
    w = {}
    for cp in list(range(32, 0x250)) + [0x2026]:
        try:
            w[str(cp)] = round(f.getlength(chr(cp)))
        except Exception:
            w[str(cp)] = round(f.getlength('?'))
    print(json.dumps({"h": size, "w": w}))
