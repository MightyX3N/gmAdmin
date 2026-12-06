"""
Builds the image assets of the companion addon (gmod/gmadmin/materials/gmadmin):
- icons.png: Material Icons (Apache-2.0, same set as txAdmin's menu) in one atlas.
  The order must match ICON_ORDER in gmod/gmadmin/lua/gmadmin/cl_ui.lua.
- logo.png: the gmAdmin logo (icon + "Admin"), rendered from the panel's SVG.

Usage (from the repo root):
    npm pack material-icons@1 && tar xzf material-icons-*.tgz   # gives ./package
    python3 scripts/gmod-assets/build.py ./package
Needs: pip install pillow fonttools, and playwright (npx playwright) for the logo.
"""
import re, sys, os, subprocess, tempfile
from PIL import Image, ImageDraw, ImageFont
from fontTools.ttLib import TTFont

ICON_ORDER = [
    "control_camera", "security", "airline_stops", "accessibility_new", "gps_fixed", "restore",
    "file_copy", "directions_car", "delete_forever", "rocket_launch", "favorite", "local_hospital",
    "announcement", "center_focus_weak", "groups", "expand_more", "code", "search", "filter_alt",
    "swap_vert", "directions_walk", "drive_eta", "close", "flash_on", "person", "format_list_bulleted",
    "menu_book", "block", "create", "error", "report_problem", "help", "arrow_drop_down",
    "check_box", "check_box_outline_blank", "admin_panel_settings", "place",
]
OUTLINED = {"report_problem"}  # txAdmin uses the outlined version of this one
COLS, CELL = 8, 128

pkg = sys.argv[1] if len(sys.argv) > 1 else "./package"
out_dir = os.path.join(os.path.dirname(__file__), "..", "..", "gmod", "gmadmin", "materials", "gmadmin")
os.makedirs(out_dir, exist_ok=True)

def ttf(name):
    f = TTFont(os.path.join(pkg, "iconfont", name))
    f.flavor = None
    path = os.path.join(tempfile.gettempdir(), name.replace(".woff", ".ttf"))
    f.save(path)
    return path

codepoints = {m.group(1): int(m.group(2), 16)
              for m in re.finditer(r'"([a-z0-9_]+)":\s*([0-9a-f]+)', open(os.path.join(pkg, "css", "_codepoints.scss")).read())}
filled = ImageFont.truetype(ttf("material-icons.woff"), CELL)
outlined = ImageFont.truetype(ttf("material-icons-outlined.woff"), CELL)

# Power-of-two square (Source handles those best): 8x8 cells, unused ones stay empty
rows = COLS
assert len(ICON_ORDER) <= COLS * rows
atlas = Image.new("RGBA", (COLS * CELL, rows * CELL), (255, 255, 255, 0))
draw = ImageDraw.Draw(atlas)
for i, name in enumerate(ICON_ORDER):
    font = outlined if name in OUTLINED else filled
    ch = chr(codepoints[name])
    x, y = (i % COLS) * CELL, (i // COLS) * CELL
    # the font's em square is the icon's 24x24 box
    ascent, _ = font.getmetrics()
    draw.text((x, y + (CELL - ascent)), ch, font=font, fill=(255, 255, 255, 255))
atlas.save(os.path.join(out_dir, "icons.png"))
print("icons.png", atlas.size)

# Logo: same SVG as the panel's LogoFullSquareGreen, 991x256 inside a 1024x256 image (power of two).
# cl_ui.lua draws only the used part (LOGO_U).
svg = """<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 1115 288' width='991' height='256'>
<defs><linearGradient id='g' x1='0' y1='0' x2='1' y2='1'><stop offset='0' stop-color='#4FB3FF'/><stop offset='1' stop-color='#1565C0'/></linearGradient></defs>
<rect width='288' height='288' rx='56' fill='url(#g)'/>
<text x='144' y='196' text-anchor='middle' font-family='Inter' font-weight='800' font-size='168' letter-spacing='-10' fill='#fff'>gm</text>
<text x='330' y='222' font-family='Inter' font-weight='700' font-size='236' letter-spacing='-8' fill='url(#g)'>Admin</text>
</svg>"""
html = f"<html><body style='margin:0;background:transparent'>{svg}</body></html>"
script = f"""
const {{ chromium }} = require('playwright');
(async () => {{
  const b = await chromium.launch(); const p = await b.newPage({{ viewport: {{ width: 1024, height: 256 }} }});
  await p.setContent({html!r}); await p.waitForTimeout(300);
  await p.screenshot({{ path: {os.path.join(out_dir, 'logo.png')!r}, omitBackground: true, clip: {{ x: 0, y: 0, width: 1024, height: 256 }} }});
  await b.close();
}})();
"""
subprocess.run(["node", "-e", script], check=True)
print("logo.png")
