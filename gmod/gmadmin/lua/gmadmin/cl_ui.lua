-- Player-facing UI: theme and drawing helpers for the menu, notifications, the warning screen
-- and the player ID overlay. Everything is drawn by gmAdmin itself (no default Derma look),
-- copying txAdmin's in-game menu. Sizes are txAdmin's pixel values at 1080p, scaled to the screen.
local GA = GMADMIN

-- =============================================
-- Theme (txAdmin's menu palette, with gmAdmin's blue as the primary color)
-- =============================================
GA.Theme = {
    primary = Color(79, 179, 255),
    primaryDark = Color(36, 92, 140),
    success = Color(0, 149, 108),
    warning = Color(255, 189, 22),
    error = Color(194, 13, 37),
    info = Color(9, 96, 186),
    bg = Color(21, 26, 31),          -- #151a1f
    paper = Color(36, 40, 43),       -- #24282B
    selected = Color(255, 255, 255, 26),
    selectedBorder = Color(255, 255, 255, 38),
    hover = Color(255, 255, 255, 20),
    text = Color(255, 255, 255),
    textSecondary = Color(221, 221, 221, 138),
    divider = Color(221, 221, 221, 138),
    disabledText = Color(255, 255, 255, 77),
    disabledBorder = Color(255, 255, 255, 31),
    inputLine = Color(255, 255, 255, 179),
    backdrop = Color(0, 0, 0, 128),
}
local TH = GA.Theme

--- Scale for txAdmin's 1080p pixel values
local scale = 1
local function updateScale()
    scale = math.max(ScrH() / 1080, 0.6)
end
updateScale()
function GA.S(px)
    return math.Round(px * scale)
end
local S = GA.S

-- =============================================
-- Fonts: made on demand for each size/weight, remade when the resolution changes
-- =============================================
local fonts = {}
function GA.Font(size, weight, mono)
    weight = weight or 400
    local key = size .. "_" .. weight .. (mono and "_m" or "")
    if fonts[key] then return fonts[key] end
    local name = "gmAdmin_" .. key
    -- txAdmin's sizes are CSS sizes (the letters). A Source font's size is the whole line
    -- (ascent + descent), which for Roboto is 1.17 times the CSS size.
    surface.CreateFont(name, {
        font = mono and "Courier New" or "Roboto",
        size = math.max(math.Round(size * 1.17 * scale), 10),
        weight = weight,
        extended = true,
        antialias = true,
    })
    fonts[key] = name
    return name
end
hook.Add("OnScreenSizeChanged", "gmAdmin_UIScale", function()
    updateScale()
    fonts = {}
end)

-- =============================================
-- Icons (Material Icons, same set as txAdmin) from one atlas image
-- =============================================
local ICON_ORDER = {
    "control_camera", "security", "airline_stops", "accessibility_new", "gps_fixed", "restore",
    "file_copy", "directions_car", "delete_forever", "rocket_launch", "favorite", "local_hospital",
    "announcement", "center_focus_weak", "groups", "expand_more", "code", "search", "filter_alt",
    "swap_vert", "directions_walk", "drive_eta", "close", "flash_on", "person", "format_list_bulleted",
    "menu_book", "block", "create", "error", "report_problem", "help", "arrow_drop_down",
    "check_box", "check_box_outline_blank", "admin_panel_settings", "place",
}
local ICON_COLS = 8
local iconIndex = {}
for i, name in ipairs(ICON_ORDER) do iconIndex[name] = i - 1 end
local iconMat = Material("gmadmin/icons.png", "smooth mips")
local iconRows = ICON_COLS -- the atlas is a square of 8x8 cells

function GA.Icon(name, x, y, size, col)
    local idx = iconIndex[name]
    if not idx then return end
    local cx, cy = idx % ICON_COLS, math.floor(idx / ICON_COLS)
    surface.SetMaterial(iconMat)
    surface.SetDrawColor(col or TH.text)
    surface.DrawTexturedRectUV(x, y, size, size, cx / ICON_COLS, cy / iconRows, (cx + 1) / ICON_COLS, (cy + 1) / iconRows)
end

local logoMat = Material("gmadmin/logo.png", "smooth mips")
local LOGO_U = 991 / 1024 -- the logo fills 991x256 of the 1024x256 image
function GA.DrawLogo(x, y, h)
    local w = h * 991 / 256
    surface.SetMaterial(logoMat)
    surface.SetDrawColor(255, 255, 255)
    surface.DrawTexturedRectUV(x - w / 2, y, w, h, 0, 0, LOGO_U, 1)
    return w
end

-- =============================================
-- Drawing helpers
-- =============================================
function GA.Box(r, x, y, w, h, col)
    if w <= 0 or h <= 0 then return end
    draw.RoundedBox(math.min(r, math.floor(math.min(w, h) / 2)), x, y, w, h, col)
end

--- Rounded box with a border, fill is drawn inside the border
function GA.OutlineBox(r, x, y, w, h, border, fill, thick)
    thick = thick or 1
    GA.Box(r, x, y, w, h, border)
    GA.Box(math.max(r - thick, 0), x + thick, y + thick, w - thick * 2, h - thick * 2, fill)
end

function GA.TextSize(text, font)
    surface.SetFont(font)
    return surface.GetTextSize(text)
end

function GA.Text(text, font, x, y, col, ax, ay)
    return draw.SimpleText(text, font, x, y, col, ax or TEXT_ALIGN_LEFT, ay or TEXT_ALIGN_TOP)
end

--- Text with extra space between letters (txAdmin's tabs and titles)
function GA.SpacedText(text, font, x, y, col, spacing, ax)
    surface.SetFont(font)
    local total = 0
    for _, ch in utf8.codes(text) do
        total = total + surface.GetTextSize(utf8.char(ch)) + spacing
    end
    total = total - spacing
    if ax == TEXT_ALIGN_CENTER then x = x - total / 2 elseif ax == TEXT_ALIGN_RIGHT then x = x - total end
    surface.SetTextColor(col)
    for _, ch in utf8.codes(text) do
        local c = utf8.char(ch)
        surface.SetTextPos(math.Round(x), math.Round(y))
        surface.DrawText(c)
        x = x + surface.GetTextSize(c) + spacing
    end
    return total
end

--- Cuts text to fit maxW, adding "..."
function GA.Ellipsis(text, font, maxW)
    surface.SetFont(font)
    if surface.GetTextSize(text) <= maxW then return text end
    local out = ""
    for _, ch in utf8.codes(text) do
        local test = out .. utf8.char(ch)
        if surface.GetTextSize(test .. "...") > maxW then break end
        out = test
    end
    return out .. "..."
end

--- Splits text into lines that fit maxW
function GA.Wrap(text, font, maxW)
    surface.SetFont(font)
    local lines = {}
    for _, paragraph in ipairs(string.Explode("\n", tostring(text))) do
        local line = ""
        for word in paragraph:gmatch("%S+") do
            local test = line == "" and word or (line .. " " .. word)
            if surface.GetTextSize(test) > maxW and line ~= "" then
                lines[#lines + 1] = line
                line = word
            else
                line = test
            end
        end
        lines[#lines + 1] = line
    end
    return lines
end

--- Spinning ring (MUI's CircularProgress)
function GA.Spinner(cx, cy, radius, col, thick)
    thick = thick or math.max(S(4), 2)
    local start = (RealTime() * 360) % 360
    local len = 90 + math.sin(RealTime() * 3) * 70 + 70
    draw.NoTexture()
    surface.SetDrawColor(col)
    local steps = 24
    for i = 0, steps - 1 do
        local a1 = math.rad(start + len * i / steps)
        local a2 = math.rad(start + len * (i + 1) / steps)
        surface.DrawPoly({
            { x = cx + math.cos(a1) * radius, y = cy + math.sin(a1) * radius },
            { x = cx + math.cos(a2) * radius, y = cy + math.sin(a2) * radius },
            { x = cx + math.cos(a2) * (radius - thick), y = cy + math.sin(a2) * (radius - thick) },
            { x = cx + math.cos(a1) * (radius - thick), y = cy + math.sin(a1) * (radius - thick) },
        })
    end
end

--- Small arrow pointing up (tooltip arrow)
function GA.ArrowUp(cx, y, w, h, col)
    draw.NoTexture()
    surface.SetDrawColor(col)
    surface.DrawPoly({ { x = cx, y = y }, { x = cx + w / 2, y = y + h }, { x = cx - w / 2, y = y + h } })
end

-- =============================================
-- Translations (sent by the server to admins, for the menu)
-- =============================================
GA.Phrases = GA.Phrases or {}
function GA.T(key, vars)
    return GA.Format(GA.Phrases[key] or key, vars)
end


-- =============================================
-- Notifications: Garry's Mod's own notification system (so they look like the
-- player's HUD makes them look) with its usual sound. One notification per event.
-- =============================================
local NOTIFY_SECS = 6
function GA.Notice(text, kind)
    text = tostring(text or "")
    if text == "" then return end
    local nType = NOTIFY_GENERIC
    if kind == "error" then nType = NOTIFY_ERROR elseif kind == "hint" then nType = NOTIFY_HINT end
    -- Notifications are one line: very long texts are cut, and the full text goes to the console
    local shown = text:gsub("[\r\n]+", " ")
    local maxW = ScrW() * 0.6
    if surface.GetTextSize then
        surface.SetFont("GModNotify")
        if surface.GetTextSize(shown) > maxW then
            shown = GA.Ellipsis(shown, "GModNotify", maxW)
            chat.AddText(GA.COLOR, "[gmAdmin] ", color_white, text)
        end
    end
    notification.AddLegacy(shown, nType, math.Clamp(NOTIFY_SECS + #text / 25, NOTIFY_SECS, 15))
    surface.PlaySound("ambient/water/drip" .. math.random(1, 4) .. ".wav")
    MsgC(GA.COLOR, "[gmAdmin] ", color_white, text, "\n")
end

net.Receive(GA.NET.announcement, function()
    local title = net.ReadString()
    local message = net.ReadString()
    GA.Notice(title .. " " .. message)
end)

net.Receive(GA.NET.directMessage, function()
    local title = net.ReadString()
    local message = net.ReadString()
    GA.Notice(title .. " " .. message)
end)

net.Receive(GA.NET.notify, function()
    local text = net.ReadString()
    local isError = net.ReadBool()
    GA.Notice(text, isError and "error" or nil)
end)


-- =============================================
-- Warning: txAdmin's full screen warning. Hold the key for 10 seconds to dismiss.
-- =============================================
local warning
local HOLD_SECS = 10
local SND_OPEN = "gmadmin/warning_open.mp3"
local SND_PULSE = "gmadmin/warning_pulse.mp3"

net.Receive(GA.NET.warning, function()
    warning = {
        author = net.ReadString(),
        reason = net.ReadString(),
        actionId = net.ReadString(),
        isNew = net.ReadBool(),
        title = net.ReadString(),
        warnedBy = net.ReadString(),
        stale = net.ReadString(),
        instruction = net.ReadString(), -- with %{smart_count} still in it
        keyName = net.ReadString(),
        secsRemaining = HOLD_SECS,
        resetCounter = 0,
        holding = false,
        holdStart = 0,
        lastPulse = 0,
        bounceAt = 0,
        shown = RealTime(),
        fade = 0,
    }
    surface.PlaySound(SND_OPEN)
end)

hook.Add("Think", "gmAdmin_WarningHold", function()
    if not warning then return end
    local w = warning
    if w.closing then
        if RealTime() - w.closing > 0.4 then warning = nil end
        return
    end
    local down = input.IsKeyDown(KEY_SPACE) and not gui.IsGameUIVisible() and RealTime() - w.shown > 0.5
    if down then
        if not w.holding then
            w.holding = true
            w.holdStart = RealTime()
            w.lastPulse = RealTime()
        end
        local elapsed = RealTime() - w.holdStart
        local remaining = HOLD_SECS - math.floor(elapsed)
        if remaining ~= w.secsRemaining then
            w.secsRemaining = remaining
            w.bounceAt = RealTime()
            surface.PlaySound(SND_PULSE)
        end
        if elapsed >= HOLD_SECS then
            net.Start(GA.NET.ackWarning)
                net.WriteString(w.actionId)
            net.SendToServer()
            surface.PlaySound(SND_PULSE)
            w.closing = RealTime()
        end
    elseif w.holding then
        -- Let go too early: start over, like txAdmin
        w.holding = false
        w.secsRemaining = HOLD_SECS
        w.resetCounter = w.resetCounter + 1
        surface.PlaySound(SND_OPEN)
    end
end)

--- Dashed rectangle outline (the warning box border)
local function dashedRect(x, y, w, h, thick, dash, gap, col)
    surface.SetDrawColor(col)
    local step = dash + gap
    for px = x, x + w - dash, step do
        surface.DrawRect(px, y, dash, thick)
        surface.DrawRect(px, y + h - thick, dash, thick)
    end
    for py = y, y + h - dash, step do
        surface.DrawRect(x, py, thick, dash)
        surface.DrawRect(x + w - thick, py, thick, dash)
    end
end

hook.Add("HUDPaint", "gmAdmin_Warning", function()
    if not warning then return end
    local w = warning
    local sw, sh = ScrW(), ScrH()
    local fadeIn = math.Clamp((RealTime() - w.shown) / 0.25, 0, 1)
    local fadeOut = w.closing and math.Clamp(1 - (RealTime() - w.closing) / 0.4, 0, 1) or 1
    surface.SetAlphaMultiplier(fadeIn * fadeOut)

    -- Background, briefly lighter on every pulse (txAdmin's "miniBounce")
    local bg = 0.95
    local since = RealTime() - w.bounceAt
    if since < 0.5 then
        local t = since / 0.5
        if t < 0.3 then bg = Lerp(t / 0.3, 0.95, 0.6)
        elseif t < 0.6 then bg = Lerp((t - 0.3) / 0.3, 0.6, 0.3)
        elseif t < 0.7 then bg = Lerp((t - 0.6) / 0.1, 0.3, 0.6)
        else bg = Lerp((t - 0.7) / 0.3, 0.6, 0.95) end
    end
    surface.SetDrawColor(133, 3, 3, 255 * bg)
    surface.DrawRect(0, 0, sw, sh)

    local white = Color(245, 245, 245)
    local boxW = math.min(S(700), sw - S(64))
    local pad = S(32)
    local fMsg = GA.Font(24, 400)
    local fTitle = GA.Font(48, 700)
    local fBy = GA.Font(14, 400)
    local fInstr = GA.Font(16 * math.min(1.5, 0.9 + w.resetCounter * 0.15), 600)
    local fKey = GA.Font(16 * math.min(1.5, 0.9 + w.resetCounter * 0.15) * 1.25, 600, true)

    local msgLines = GA.Wrap(w.reason, fMsg, boxW - pad * 2)
    local _, msgLineH = GA.TextSize("Ag", fMsg)
    local _, titleH = GA.TextSize("Ag", fTitle)
    local _, byH = GA.TextSize("Ag", fBy)
    -- txAdmin: 32px padding, title pulled up 20px, underlined (5px + 2px), 18px gap,
    -- message, "warned by" line pulled down 20px into the bottom padding
    local titleTop = pad - S(20)
    local msgTop = titleTop + titleH + S(5) + S(2) + S(18)
    local innerH = msgTop + #msgLines * msgLineH + byH + pad - S(20)
    local staleH = 0
    if not w.isNew then staleH = S(16) + select(2, GA.TextSize("Ag", fInstr)) end
    local _, instrH = GA.TextSize("Ag", fKey)
    local gapH = S(16)
    local totalH = innerH + staleH + gapH + instrH
    local bx = (sw - boxW) / 2
    local by = (sh - totalH) / 2

    -- Box
    dashedRect(bx, by, boxW, innerH, S(3), S(9), S(6), white)

    -- Title: icon, WARNING, icon, underlined
    local iconSize = S(48)
    local titleW = GA.TextSize(w.title, fTitle)
    local iconGap = S(4)
    local rowW = iconSize * 2 + iconGap * 2 + titleW
    local tx = sw / 2 - rowW / 2
    local ty = by + titleTop
    GA.Icon("report_problem", tx, ty + (titleH - iconSize) / 2, iconSize, Color(233, 150, 122))
    GA.Text(w.title, fTitle, tx + iconSize + iconGap, ty, white)
    GA.Icon("report_problem", tx + iconSize + iconGap * 2 + titleW, ty + (titleH - iconSize) / 2, iconSize, Color(233, 150, 122))
    surface.SetDrawColor(white)
    surface.DrawRect(tx, ty + titleH + S(5), rowW, S(2))

    -- Message
    local y = by + msgTop
    for _, line in ipairs(msgLines) do
        GA.SpacedText(line, fMsg, sw / 2, y, white, 1, TEXT_ALIGN_CENTER)
        y = y + msgLineH
    end
    local byCol = Color(245, 245, 245, 217)
    GA.SpacedText(w.warnedBy .. " " .. w.author, fBy, bx + boxW - pad, y, byCol, 1, TEXT_ALIGN_RIGHT)

    y = by + innerH
    if not w.isNew then
        y = y + S(16)
        GA.SpacedText(w.stale, fInstr, sw / 2, y, Color(245, 245, 245, 217), 1, TEXT_ALIGN_CENTER)
        y = y + select(2, GA.TextSize("Ag", fInstr))
    end
    y = y + gapH

    -- "Hold [SPACE] for 10 seconds to dismiss this message."
    local text = GA.Format(w.instruction, { smart_count = w.secsRemaining })
    local head, tail = text:match("^(.-)%%R%%(.*)$")
    if not head then head, tail = text, "" end
    head, tail = string.Trim(head), string.Trim(tail)
    local keyPadX, keyPadY = S(6), S(3)
    local headW = GA.TextSize(head .. " ", fInstr)
    local keyW, keyH = GA.TextSize(w.keyName, fKey)
    local tailW = GA.TextSize(" " .. tail, fInstr)
    local full = headW + keyW + keyPadX * 2 + tailW
    local ix = sw / 2 - full / 2
    local _, fH = GA.TextSize("Ag", fInstr)
    local mid = y + instrH / 2
    GA.Text(head .. " ", fInstr, ix, mid, white, TEXT_ALIGN_LEFT, TEXT_ALIGN_CENTER)
    ix = ix + headW
    GA.OutlineBox(S(4), ix, mid - keyH / 2 - keyPadY, keyW + keyPadX * 2, keyH + keyPadY * 2, Color(255, 255, 255, 64), Color(255, 255, 255, 38))
    GA.Text(w.keyName, fKey, ix + keyPadX, mid, white, TEXT_ALIGN_LEFT, TEXT_ALIGN_CENTER)
    ix = ix + keyW + keyPadX * 2
    GA.Text(" " .. tail, fInstr, ix, mid, white, TEXT_ALIGN_LEFT, TEXT_ALIGN_CENTER)

    surface.SetAlphaMultiplier(1)
end)

-- Keep the warning on screen: block other key binds while it shows
hook.Add("PlayerBindPress", "gmAdmin_WarningBlock", function(_, bind)
    if warning and not warning.closing and not bind:find("messagemode") then return true end
end)
hook.Add("HUDShouldDraw", "gmAdmin_WarningHideHud", function(name)
    if warning and not warning.closing and name ~= "CHudGMod" and name ~= "CHudChat" then return false end
end)


-- =============================================
-- Player IDs above heads (txAdmin's "Toggle Player IDs")
-- =============================================
GA.ShowPlayerIds = false
local ID_RANGE = 300 * 52.49 -- 300 m

hook.Add("HUDPaint", "gmAdmin_PlayerIds", function()
    if not GA.ShowPlayerIds then return end
    local me = LocalPlayer()
    if not IsValid(me) then return end
    local myPos = me:EyePos()
    local font = GA.Font(16, 600)
    for _, ply in ipairs(player.GetAll()) do
        if ply ~= me and ply:Alive() and not ply:IsDormant() then
            local pos = ply:GetPos() + Vector(0, 0, ply:OBBMaxs().z + 12)
            local dist = pos:Distance(myPos)
            if dist < ID_RANGE then
                local scr = pos:ToScreen()
                if scr.visible then
                    local text = "[" .. ply:UserID() .. "] " .. ply:Nick()
                    local tw, th = GA.TextSize(text, font)
                    local alpha = math.Clamp(1 - dist / ID_RANGE, 0.35, 1)
                    GA.Box(S(6), scr.x - tw / 2 - S(8), scr.y - th - S(6), tw + S(16), th + S(6), Color(21, 26, 31, 200 * alpha))
                    GA.Text(text, font, scr.x, scr.y - th - S(3), Color(255, 255, 255, 255 * alpha), TEXT_ALIGN_CENTER)
                end
            end
        end
    end
end)


-- =============================================
-- Drunk (troll action): wobbly, blurry view for a while
-- =============================================
local drunkUntil = 0
net.Receive(GA.NET.drunk, function()
    drunkUntil = CurTime() + net.ReadFloat()
end)
hook.Add("RenderScreenspaceEffects", "gmAdmin_Drunk", function()
    if CurTime() > drunkUntil then return end
    DrawMotionBlur(0.08, 0.9, 0.02)
end)
hook.Add("CalcView", "gmAdmin_Drunk", function(ply, origin, angles, fov)
    if CurTime() > drunkUntil then return end
    local t = CurTime()
    angles.r = angles.r + math.sin(t * 1.3) * 8
    angles.p = angles.p + math.sin(t * 0.9) * 3
    return { origin = origin, angles = angles, fov = fov }
end)
