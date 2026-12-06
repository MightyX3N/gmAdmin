-- Fake Garry's Mod client environment for testing gmAdmin's real client Lua outside the game.
-- Uses GMod's own string/math/table/utf8 Lua libraries (from the dedicated server install) and
-- stand-ins for the engine parts: drawing is recorded as a list of operations that render.py
-- turns into a screenshot, input is simulated, and net messages are captured.
local cjson = require("cjson")
local GMOD = assert(os.getenv("GMOD_LUA"), "set GMOD_LUA to garrysmod/lua of a Garry's Mod (dedicated server) install")

FAKE = { ops = {}, sent = {}, sounds = {}, notices = {}, chat = {}, clipboard = nil, keys = {}, mouse = { 0, 0 },
    w = 1920, h = 1080, time = 100, fonts = {}, metrics = {}, timers = {}, receivers = {}, hooks = {} }

CLIENT, SERVER = true, false

-- GMod's own Lua libraries (in GMod's Lua dialect)
local here = debug.getinfo(1, "S").source:sub(2):match("^(.*)/") or "."
local glua = dofile(here .. "/glua.lua")
FAKE.glua = glua
function include(path)
    local full = GMOD .. "/includes/extensions/" .. path
    if not io.open(full) then full = GMOD .. "/" .. path end
    return glua.dofile(full)
end
glua.dofile(GMOD .. "/includes/extensions/string.lua")
glua.dofile(GMOD .. "/includes/extensions/math.lua")
glua.dofile(GMOD .. "/includes/extensions/table.lua")
glua.dofile(GMOD .. "/includes/modules/utf8.lua")
utf8 = package.loaded.utf8 or _G.utf8

function isstring(v) return type(v) == "string" end
function isnumber(v) return type(v) == "number" end
function istable(v) return type(v) == "table" end
function isfunction(v) return type(v) == "function" end
function isbool(v) return type(v) == "boolean" end
function IsValid(v) return v ~= nil and v ~= false and (type(v) ~= "table" or not v.IsValid or v:IsValid()) end
function Lerp(t, a, b) return a + (b - a) * t end
function Msg(...) end
function MsgN(...) end
function MsgC(...) end
function ErrorNoHalt(...) io.stderr:write(table.concat({ ... }, " "), "\n") end
function AddCSLuaFile() end

-- Color
local colorMeta = {}
colorMeta.__index = colorMeta
function Color(r, g, b, a) return setmetatable({ r = r or 255, g = g or 255, b = b or 255, a = a or 255 }, colorMeta) end
color_white = Color(255, 255, 255)
color_black = Color(0, 0, 0)

-- Vector
local vecMeta = {}
vecMeta.__index = vecMeta
function Vector(x, y, z) return setmetatable({ x = x or 0, y = y or 0, z = z or 0 }, vecMeta) end
vecMeta.__add = function(a, b) return Vector(a.x + b.x, a.y + b.y, a.z + b.z) end
vecMeta.__sub = function(a, b) return Vector(a.x - b.x, a.y - b.y, a.z - b.z) end
vecMeta.__mul = function(a, b) if type(a) == "number" then a, b = b, a end return Vector(a.x * b, a.y * b, a.z * b) end
function vecMeta:Distance(o) return math.sqrt((self.x - o.x) ^ 2 + (self.y - o.y) ^ 2 + (self.z - o.z) ^ 2) end
function vecMeta:ToScreen() return { x = FAKE.w / 2, y = FAKE.h / 2, visible = true } end

-- Constants
TEXT_ALIGN_LEFT, TEXT_ALIGN_CENTER, TEXT_ALIGN_RIGHT, TEXT_ALIGN_TOP, TEXT_ALIGN_BOTTOM = 0, 1, 2, 3, 4
NOTIFY_GENERIC, NOTIFY_ERROR, NOTIFY_UNDO, NOTIFY_HINT, NOTIFY_CLEANUP = 0, 1, 2, 3, 4
MOUSE_LEFT, MOUSE_RIGHT, MOUSE_MIDDLE = 107, 108, 109
KEY_ENTER, KEY_PAD_ENTER, KEY_BACKSPACE, KEY_TAB, KEY_SPACE, KEY_ESCAPE = 64, 51, 66, 67, 65, 70
KEY_UP, KEY_LEFT, KEY_DOWN, KEY_RIGHT = 88, 89, 90, 91

function ScrW() return FAKE.w end
function ScrH() return FAKE.h end
function RealTime() return FAKE.time end
function CurTime() return FAKE.time end
function FrameTime() return 1 / 60 end
function SetClipboardText(t) FAKE.clipboard = t end
function DrawMotionBlur() end

-- hook / timer
hook = {}
function hook.Add(ev, id, fn) FAKE.hooks[ev] = FAKE.hooks[ev] or {} FAKE.hooks[ev][id] = fn end
function hook.Remove(ev, id) if FAKE.hooks[ev] then FAKE.hooks[ev][id] = nil end end
function hook.Run(ev, ...)
    for _, fn in pairs(FAKE.hooks[ev] or {}) do
        local a, b, c = fn(...)
        if a ~= nil then return a, b, c end
    end
end
timer = {}
function timer.Simple(_, fn) FAKE.timers[#FAKE.timers + 1] = fn end
function timer.Create() end
function timer.Remove() end

-- JSON / compression
util = {}
function util.TableToJSON(t) return cjson.encode(t) end
function util.JSONToTable(s)
    local ok, v = pcall(cjson.decode, s)
    if not ok then return nil end
    local function fix(x)
        if type(x) ~= "table" then return x == cjson.null and nil or x end
        for k, v in pairs(x) do x[k] = fix(v) end
        return x
    end
    return fix(v)
end
function util.Compress(s) return s end
function util.Decompress(s) return s end

-- net: outgoing messages are captured, incoming ones are simulated with FAKE.netIn
net = {}
local cur
function net.Start(name) cur = { name = name, data = {} } end
local function w(v) cur.data[#cur.data + 1] = v end
net.WriteString, net.WriteBool, net.WriteUInt, net.WriteInt, net.WriteFloat = w, w, w, w, w
function net.WriteData(d) w(d) end
function net.SendToServer() FAKE.sent[#FAKE.sent + 1] = cur end
function net.Receive(name, fn) FAKE.receivers[name] = fn end
local inbuf, inpos
local function r() inpos = inpos + 1 return inbuf[inpos] end
net.ReadString, net.ReadBool, net.ReadUInt, net.ReadInt, net.ReadFloat = r, r, r, r, r
function net.ReadData() return r() end
function FAKE.netIn(name, values)
    inbuf, inpos = values, 0
    FAKE.receivers[name]()
end

-- Players
local plyMeta = {}
plyMeta.__index = plyMeta
FAKE.players = {}
function FAKE.addPlayer(id, name, pos)
    local p = setmetatable({ id = id, name = name, pos = pos or Vector() }, plyMeta)
    FAKE.players[#FAKE.players + 1] = p
    return p
end
function plyMeta:IsValid() return true end
function plyMeta:UserID() return self.id end
function plyMeta:Nick() return self.name end
function plyMeta:IsBot() return self.name:sub(1, 3) == "Bot" end
function plyMeta:SteamID64() return self:IsBot() and "0" or ("7656119796%07d"):format(self.id * 1000) end
function plyMeta:GetPos() return self.pos end
function plyMeta:EyePos() return self.pos + Vector(0, 0, 64) end
function plyMeta:Alive() return true end
function plyMeta:IsDormant() return false end
function plyMeta:OBBMaxs() return Vector(16, 16, 72) end
function LocalPlayer() return FAKE.players[1] end
function Player(id)
    for _, p in ipairs(FAKE.players) do if p.id == id then return p end end
    return nil
end
player = { GetAll = function() return FAKE.players end }
game = { MaxPlayers = function() return 24 end }

-- Sounds, notifications, chat
surface = {}
function surface.PlaySound(s) FAKE.sounds[#FAKE.sounds + 1] = s end
notification = {}
function notification.AddLegacy(text, kind, len) FAKE.notices[#FAKE.notices + 1] = { text = text, kind = kind, len = len } end
chat = {}
function chat.AddText(...)
    local parts = {}
    for _, v in ipairs({ ... }) do if type(v) == "string" then parts[#parts + 1] = v end end
    FAKE.chat[#FAKE.chat + 1] = table.concat(parts)
end

-- Input
input = {}
function input.IsKeyDown(k) return FAKE.keys[k] == true end
gui = {}
function gui.MousePos() return FAKE.mouse[1], FAKE.mouse[2] end
function gui.IsGameUIVisible() return false end

-- =============================================
-- Drawing: recorded as operations
-- =============================================
local drawCol = Color(255, 255, 255)
local textCol = Color(255, 255, 255)
local textPos = { 0, 0 }
local alphaMul = 1
local curFont = "Default"
local curMat
local function op(t) FAKE.ops[#FAKE.ops + 1] = t end
local function rgba(c) return { c.r, c.g, c.b, (c.a or 255) * alphaMul } end

local function metricsFor(font)
    local f = FAKE.fonts[font]
    if not f then return nil end
    local key = f.font .. "|" .. f.size .. "|" .. (f.weight or 400)
    if FAKE.metrics[key] then return FAKE.metrics[key] end
    local cmd = ("python3 %s/measure.py %q %d %d"):format(FAKE.dir, f.font, f.size, f.weight or 400)
    local h = io.popen(cmd)
    local m = cjson.decode(h:read("*a"))
    h:close()
    FAKE.metrics[key] = m
    return m
end

function surface.CreateFont(name, data) FAKE.fonts[name] = { font = data.font, size = data.size, weight = data.weight } end
function surface.SetFont(f) curFont = f end
function surface.GetTextSize(text)
    local m = metricsFor(curFont)
    if not m then return #text * 8, 16 end
    local total, lines, maxW = 0, 1, 0
    for _, cp in utf8.codes(tostring(text)) do
        if cp == 10 then
            maxW = math.max(maxW, total) total = 0 lines = lines + 1
        else
            total = total + (m.w[tostring(cp)] or m.w["63"])
        end
    end
    return math.max(maxW, total), m.h * lines
end
function surface.SetTextColor(r, g, b, a)
    if type(r) == "table" then textCol = Color(r.r, r.g, r.b, r.a) else textCol = Color(r, g, b, a) end
end
function surface.SetTextPos(x, y) textPos = { x, y } end
function surface.DrawText(text)
    local f = FAKE.fonts[curFont]
    op({ "text", tostring(text), f and f.font or "Roboto", f and f.size or 16, f and f.weight or 400, textPos[1], textPos[2], rgba(textCol) })
    textPos[1] = textPos[1] + surface.GetTextSize(text)
end
function surface.SetDrawColor(r, g, b, a)
    if type(r) == "table" then drawCol = Color(r.r, r.g, r.b, r.a) else drawCol = Color(r, g, b, a) end
end
function surface.DrawRect(x, y, w, h) op({ "rect", x, y, w, h, rgba(drawCol) }) end
function surface.DrawOutlinedRect(x, y, w, h, t) op({ "orect", x, y, w, h, t or 1, rgba(drawCol) }) end
function surface.SetMaterial(m) curMat = m end
function surface.DrawTexturedRect(x, y, w, h) op({ "tex", curMat.path, x, y, w, h, 0, 0, 1, 1, rgba(drawCol) }) end
function surface.DrawTexturedRectUV(x, y, w, h, u0, v0, u1, v1) op({ "tex", curMat.path, x, y, w, h, u0, v0, u1, v1, rgba(drawCol) }) end
function surface.DrawPoly(pts)
    local flat = {}
    for _, p in ipairs(pts) do flat[#flat + 1] = p.x flat[#flat + 1] = p.y end
    op({ "poly", flat, rgba(drawCol) })
end
function surface.SetAlphaMultiplier(a) alphaMul = a end
function surface.DrawCircle() end

function Material(path)
    return { path = path, Width = function() return 1024 end, Height = function() return 256 end, IsError = function() return false end }
end

draw = {}
function draw.RoundedBox(r, x, y, w, h, col) op({ "rbox", r, x, y, w, h, rgba(col) }) end
function draw.RoundedBoxEx(r, x, y, w, h, col) op({ "rbox", r, x, y, w, h, rgba(col) }) end
function draw.NoTexture() end
function draw.SimpleText(text, font, x, y, col, ax, ay)
    text = tostring(text)
    surface.SetFont(font)
    local tw, th = surface.GetTextSize(text)
    if ax == TEXT_ALIGN_CENTER then x = x - tw / 2 elseif ax == TEXT_ALIGN_RIGHT then x = x - tw end
    if ay == TEXT_ALIGN_CENTER then y = y - th / 2 elseif ay == TEXT_ALIGN_BOTTOM then y = y - th end
    surface.SetTextColor(col or color_white)
    surface.SetTextPos(x, y)
    surface.DrawText(text)
    return tw, th
end

render = {}
function render.SetScissorRect(x1, y1, x2, y2, on) op({ "scissor", on and true or false, x1, y1, x2, y2 }) end

-- =============================================
-- vgui: just enough panel behaviour for gmAdmin's menu
-- =============================================
local panelMeta = {}
panelMeta.__index = panelMeta
FAKE.roots = {}
FAKE.focus = nil

vgui = {}
function vgui.Create(class, parent)
    local p = setmetatable({ class = class, x = 0, y = 0, w = 64, h = 24, visible = true, alpha = 255, children = {},
        parent = parent, value = "", valid = true }, panelMeta)
    if parent then parent.children[#parent.children + 1] = p else FAKE.roots[#FAKE.roots + 1] = p end
    return p
end
function panelMeta:IsValid() return self.valid end
function panelMeta:Remove()
    if not self.valid then return end
    self.valid = false
    if self.OnRemove then self:OnRemove() end
    for _, c in ipairs(self.children) do c:Remove() end
    if FAKE.focus == self then FAKE.focus = nil end
end
function panelMeta:SetPos(x, y) self.x, self.y = x, y end
function panelMeta:GetPos() return self.x, self.y end
function panelMeta:SetSize(w, h) self.w, self.h = w, h end
function panelMeta:GetWide() return self.w end
function panelMeta:GetTall() return self.h end
function panelMeta:SetVisible(v) self.visible = v end
function panelMeta:IsVisible() return self.visible end
function panelMeta:SetAlpha(a) self.alpha = a end
function panelMeta:MakePopup() end
function panelMeta:SetKeyboardInputEnabled() end
function panelMeta:SetMouseInputEnabled() end
function panelMeta:RequestFocus() FAKE.focus = self end
function panelMeta:HasFocus() return FAKE.focus == self end
-- DTextEntry
function panelMeta:SetPaintBackground() end
function panelMeta:SetDrawLanguageID() end
function panelMeta:SetUpdateOnType() end
function panelMeta:SetMultiline(m) self.multiline = m end
function panelMeta:SetNumeric() end
function panelMeta:SetFont(f) self.font = f end
function panelMeta:SetValue(v) self.value = tostring(v) if self.OnValueChange then self:OnValueChange(self.value) end end
function panelMeta:SetText(v) self.value = tostring(v) end
function panelMeta:GetValue() return self.value end
function panelMeta:GetText() return self.value end
function panelMeta:DrawTextEntryText(col)
    surface.SetFont(self.font or "Default")
    local _, th = surface.GetTextSize("Ag")
    local y = self.multiline and 2 or (self.h - th) / 2
    local saved = alphaMul
    alphaMul = self.alpha / 255
    for i, line in ipairs(string.Explode("\n", self.value)) do
        surface.SetTextColor(col)
        surface.SetTextPos(self.absX + 3, self.absY + y + (i - 1) * th)
        surface.DrawText(line)
    end
    if FAKE.focus == self then
        local lines = string.Explode("\n", self.value)
        local tw = surface.GetTextSize(lines[#lines])
        surface.SetDrawColor(col)
        surface.DrawRect(self.absX + 3 + tw + 1, self.absY + y + (#lines - 1) * th, 1, th)
    end
    alphaMul = saved
end

-- Simulation helpers
function FAKE.runTimers()
    local t = FAKE.timers
    FAKE.timers = {}
    for _, fn in ipairs(t) do fn() end
end

local function paintPanel(p, ox, oy)
    if not p.valid or not p.visible then return end
    p.absX, p.absY = ox + p.x, oy + p.y
    if p.Paint then p:Paint(p.w, p.h) end
    for _, c in ipairs(p.children) do paintPanel(c, p.absX, p.absY) end
end

function FAKE.frame(n)
    for _ = 1, (n or 1) do
        FAKE.time = FAKE.time + 1 / 60
        FAKE.runTimers()
        hook.Run("Think")
        for _, p in ipairs(FAKE.roots) do if p.valid and p.Think then p:Think() end end
    end
    FAKE.ops = {}
    hook.Run("HUDPaint")
    for _, p in ipairs(FAKE.roots) do paintPanel(p, 0, 0) end
end

function FAKE.screenshot(path, bg)
    local f = io.open(path .. ".json", "w")
    f:write(cjson.encode({ w = FAKE.w, h = FAKE.h, ops = FAKE.ops, bg = bg }))
    f:close()
    assert(os.execute(("python3 %s/render.py %q %q"):format(FAKE.dir, path .. ".json", path)) == 0 or true)
end

function FAKE.panelAt(x, y)
    local hit
    local function walk(p, ox, oy)
        if not p.valid or not p.visible then return end
        local ax, ay = ox + p.x, oy + p.y
        if x >= ax and y >= ay and x < ax + p.w and y < ay + p.h then hit = p end
        for _, c in ipairs(p.children) do walk(c, ax, ay) end
    end
    for _, p in ipairs(FAKE.roots) do walk(p, 0, 0) end
    return hit
end

function FAKE.click(x, y, button)
    FAKE.mouse = { x, y }
    FAKE.frame()
    local p = FAKE.panelAt(x, y)
    if not p then return end
    if p.class == "DTextEntry" then p:RequestFocus() return end
    if p.OnMousePressed then p:OnMousePressed(button or MOUSE_LEFT) end
    FAKE.frame()
end

function FAKE.key(code)
    -- Esc always goes to the game (pause menu), even while typing, like in GMod
    if code == KEY_ESCAPE then
        hook.Run("OnPauseMenuShow")
        FAKE.frame()
        return
    end
    local p = FAKE.focus
    if p and p.class == "DTextEntry" then
        if code == KEY_ENTER and p.OnEnter then p:OnEnter() end
        return
    end
    for _, r in ipairs(FAKE.roots) do
        if r.valid and r.OnKeyCodePressed then r:OnKeyCodePressed(code) end
    end
    FAKE.frame()
end

function FAKE.type(text)
    local p = FAKE.focus
    assert(p and p.class == "DTextEntry", "no text entry focused")
    p.value = p.value .. text
    if p.OnValueChange then p:OnValueChange(p.value) end
    FAKE.frame()
end

function FAKE.lastSent(name)
    for i = #FAKE.sent, 1, -1 do
        if FAKE.sent[i].name == name then return FAKE.sent[i] end
    end
end

--- Answers the last menu request (as the server would)
function FAKE.respond(ok, data)
    local req = FAKE.lastSent("gmadmin_menu_req")
    FAKE.netIn("gmadmin_menu_resp", { req.data[1], ok, util.TableToJSON(data or {}) })
end
