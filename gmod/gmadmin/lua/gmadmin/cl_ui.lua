-- Player-facing UI: announcements, direct messages, warnings and small notices.
-- Everything is sized from the actual screen size.
local GA = GMADMIN

local function S(px)
    -- Scale designed for 1080p, never smaller than 0.75
    return math.Round(px * math.max(ScrH() / 1080, 0.75))
end

local function makeFonts()
    surface.CreateFont("gmAdmin_Title", { font = "Roboto", size = S(22), weight = 700, extended = true })
    surface.CreateFont("gmAdmin_Body", { font = "Roboto", size = S(19), weight = 500, extended = true })
    surface.CreateFont("gmAdmin_Small", { font = "Roboto", size = S(16), weight = 500, extended = true })
    surface.CreateFont("gmAdmin_Big", { font = "Roboto", size = S(40), weight = 800, extended = true })
end
makeFonts()
hook.Add("OnScreenSizeChanged", "gmAdmin_Fonts", makeFonts)
GA.S = S

local BG = Color(20, 22, 28, 235)
local BG_LIGHT = Color(34, 37, 46, 245)
local TEXT = Color(235, 238, 245)
local MUTED = Color(160, 166, 180)
GA.UI = { BG = BG, BG_LIGHT = BG_LIGHT, TEXT = TEXT, MUTED = MUTED }


-- =============================================
-- Stacked message cards (announcements, DMs, notices) top right
-- =============================================
local cards = {}

local function wrapText(text, font, maxWidth)
    surface.SetFont(font)
    local lines = {}
    for _, paragraph in ipairs(string.Explode("\n", text)) do
        local line = ""
        for word in paragraph:gmatch("%S+") do
            local test = line == "" and word or (line .. " " .. word)
            if surface.GetTextSize(test) > maxWidth and line ~= "" then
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

function GA.ShowCard(title, message, accent, duration)
    cards[#cards + 1] = {
        title = title,
        message = message,
        accent = accent or GA.COLOR,
        born = RealTime(),
        life = duration or math.Clamp(6 + #message / 20, 8, 25),
    }
    surface.PlaySound("buttons/button17.wav")
    MsgC(accent or GA.COLOR, "[gmAdmin] ", color_white, title, " ", message, "\n")
end

hook.Add("HUDPaint", "gmAdmin_Cards", function()
    if #cards == 0 then return end
    local width = math.min(S(460), ScrW() * 0.4)
    local pad = S(14)
    local x = ScrW() - width - S(24)
    local y = S(24)
    local now = RealTime()
    for i = #cards, 1, -1 do
        if now - cards[i].born > cards[i].life then table.remove(cards, i) end
    end
    for _, card in ipairs(cards) do
        local age = now - card.born
        local alpha = math.Clamp(math.min(age * 4, (card.life - age) * 2), 0, 1)
        local lines = wrapText(card.message, "gmAdmin_Body", width - pad * 2)
        surface.SetFont("gmAdmin_Body")
        local _, lineH = surface.GetTextSize("Ag")
        surface.SetFont("gmAdmin_Title")
        local _, titleH = surface.GetTextSize("Ag")
        local height = pad * 2 + titleH + S(6) + #lines * lineH

        surface.SetAlphaMultiplier(alpha)
        draw.RoundedBox(S(8), x, y, width, height, BG)
        draw.RoundedBoxEx(S(8), x, y, S(5), height, card.accent, true, false, true, false)
        draw.SimpleText(card.title, "gmAdmin_Title", x + pad + S(4), y + pad, card.accent)
        for li, line in ipairs(lines) do
            draw.SimpleText(line, "gmAdmin_Body", x + pad + S(4), y + pad + titleH + S(6) + (li - 1) * lineH, TEXT)
        end
        surface.SetAlphaMultiplier(1)
        y = y + height + S(10)
    end
end)

net.Receive(GA.NET.announcement, function()
    local title = net.ReadString()
    local message = net.ReadString()
    GA.ShowCard(title, message, GA.COLOR)
end)

net.Receive(GA.NET.directMessage, function()
    local title = net.ReadString()
    local message = net.ReadString()
    GA.ShowCard(title, message, Color(170, 120, 255))
end)

net.Receive(GA.NET.notify, function()
    local text = net.ReadString()
    local isError = net.ReadBool()
    GA.ShowCard("gmAdmin", text, isError and GA.COLOR_ERR or GA.COLOR, 6)
end)

net.Receive(GA.NET.frozen, function()
    local state = net.ReadBool()
    local text = net.ReadString()
    if state then GA.ShowCard("gmAdmin", text, GA.COLOR_WARN, 6) end
end)


-- =============================================
-- Warning: full screen until the player holds SPACE for 10 seconds
-- =============================================
local warning
local HOLD_SECS = 10

net.Receive(GA.NET.warning, function()
    warning = {
        author = net.ReadString(),
        reason = net.ReadString(),
        actionId = net.ReadString(),
        isNew = net.ReadBool(),
        title = net.ReadString(),
        warnedBy = net.ReadString(),
        stale = net.ReadString(),
        instruction = net.ReadString(),
        held = 0,
        shown = RealTime(),
    }
    surface.PlaySound("ambient/alarms/klaxon1.wav")
end)

hook.Add("Think", "gmAdmin_WarningHold", function()
    if not warning then return end
    if input.IsKeyDown(KEY_SPACE) and RealTime() - warning.shown > 1 then
        warning.held = warning.held + FrameTime()
        if warning.held >= HOLD_SECS then
            net.Start(GA.NET.ackWarning)
                net.WriteString(warning.actionId)
            net.SendToServer()
            warning = nil
        end
    else
        warning.held = math.max(warning.held - FrameTime() * 2, 0)
    end
end)

hook.Add("HUDPaint", "gmAdmin_Warning", function()
    if not warning then return end
    local w, h = ScrW(), ScrH()
    surface.SetDrawColor(120, 10, 10, 215)
    surface.DrawRect(0, 0, w, h)
    local boxW = math.min(S(900), w * 0.9)
    local x = (w - boxW) / 2
    local y = h * 0.25
    draw.SimpleText(warning.title, "gmAdmin_Big", w / 2, y, color_white, TEXT_ALIGN_CENTER)
    y = y + S(64)
    draw.SimpleText(warning.warnedBy .. " " .. warning.author, "gmAdmin_Title", w / 2, y, Color(255, 210, 210), TEXT_ALIGN_CENTER)
    y = y + S(48)
    for _, line in ipairs(wrapText(warning.reason, "gmAdmin_Title", boxW)) do
        draw.SimpleText(line, "gmAdmin_Title", w / 2, y, color_white, TEXT_ALIGN_CENTER)
        y = y + S(30)
    end
    if not warning.isNew then
        y = y + S(10)
        draw.SimpleText(warning.stale, "gmAdmin_Small", w / 2, y, Color(255, 210, 210), TEXT_ALIGN_CENTER)
    end
    y = y + S(50)
    draw.SimpleText(warning.instruction, "gmAdmin_Body", w / 2, y, color_white, TEXT_ALIGN_CENTER)
    y = y + S(36)
    local barW = math.min(S(420), w * 0.6)
    draw.RoundedBox(S(4), (w - barW) / 2, y, barW, S(10), Color(0, 0, 0, 150))
    draw.RoundedBox(S(4), (w - barW) / 2, y, barW * (warning.held / HOLD_SECS), S(10), color_white)
end)

-- Hide the default HUD/menus a bit while warned
hook.Add("PlayerBindPress", "gmAdmin_WarningBlock", function(_, bind)
    if warning and not bind:find("messagemode") then return true end
end)
