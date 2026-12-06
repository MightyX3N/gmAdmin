# Fake Garry's Mod test for the in-game menu

Runs the companion addon's real client Lua (`sh_shared.lua`, `cl_ui.lua`, `cl_menu.lua`) outside the game,
drives the menu with simulated keys and clicks, checks what it sends and how many notifications it shows,
and saves screenshots of every screen.

- `env.lua`: GMod's own string/math/table/utf8 libraries plus stand-ins for drawing, panels, input and net.
- `glua.lua`: converts GMod's Lua dialect (`!=`, `&&`, `//`, `continue`...) so LuaJIT can run it.
- `measure.py` / `render.py`: font sizes the way Source does them, and the screenshot renderer.

```bash
sudo apt install luajit lua-cjson && pip install pillow
GMOD_LUA=/path/to/garrysmod/lua luajit scripts/gmod-test/test_menu.lua 1920 1080 /tmp/menu
```

It shows layout and behaviour, not pixel-exact game rendering. The server side of the menu actions
needs a real server; see the `RunMenuAction` example in docs/lua.md.
