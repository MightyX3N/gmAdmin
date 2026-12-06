"""Prints the menu data (phrases, permissions) the way the panel sends them (companion.ts: getGamePhrases, English)."""
import json, re, os
root = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "..")
en = json.load(open(os.path.join(root, "locale", "en.json")))
src = open(os.path.join(root, "core", "modules", "GameAdapters", "gmod", "companion.ts")).read()
block = src[src.index("gmodEnglishOverrides"):src.index("};", src.index("gmodEnglishOverrides"))]
over = {m.group(1): m.group(2).replace("\\'", "'") for m in re.finditer(r"'([^']+)':\s*'((?:[^'\\]|\\.)*)'", block)}
out = {}
def walk(o, p):
    for k, v in o.items():
        if isinstance(v, str):
            out[p + k] = over.get(p + k, v).replace("txAdmin", "gmAdmin")
        else:
            walk(v, p + k + ".")
walk({"nui_menu": en["nui_menu"], "nui_warning": en["nui_warning"]}, "")
# The permission list, like the panel sends it (AdminStore registeredPermissions)
store = open(os.path.join(root, "core", "modules", "AdminStore", "index.js")).read()
block = store[store.index("this.registeredPermissions = {"):]
block = block[:block.index("};")]
perms = [{"key": m.group(1), "label": m.group(2)} for m in re.finditer(r"'([\w.]+)':\s*'([^']*)'", block)]
print(json.dumps({"phrases": out, "permissions": perms, "mapEnabled": False}))
