-- In-game admin menu (!gmadmin in chat, or the gmadmin console command).
local GA = GMADMIN

GA.MyAdmin = GA.MyAdmin or false -- { name, perms } when authenticated
local menuEnabled = true
local pending = {}
local reqCounter = 0
local frame

net.Receive(GA.NET.setAdmin, function()
    local isAdmin = net.ReadBool()
    local name = net.ReadString()
    local perms = util.JSONToTable(net.ReadString()) or {}
    local reason = net.ReadString()
    menuEnabled = net.ReadBool()
    if isAdmin then
        GA.MyAdmin = { name = name, perms = perms }
        if menuEnabled then
            chat.AddText(GA.COLOR, "[gmAdmin] ", color_white, "Logged in as " .. name .. ". Type !gmadmin to open the admin menu.")
        end
    else
        GA.MyAdmin = false
        if IsValid(frame) then frame:Remove() end
        if reason ~= "" and reason ~= "nui_admin_not_found" and reason ~= "admin not found" then
            MsgC(GA.COLOR, "[gmAdmin] ", color_white, "Admin auth: " .. reason .. "\n")
        end
    end
end)

--- Sends a menu action to the server. cb(ok, data)
function GA.MenuRequest(action, args, cb)
    reqCounter = (reqCounter + 1) % 65535
    pending[reqCounter] = cb
    net.Start(GA.NET.menuRequest)
        net.WriteUInt(reqCounter, 16)
        net.WriteString(action)
        net.WriteString(util.TableToJSON(args or {}))
    net.SendToServer()
end

net.Receive(GA.NET.menuResponse, function()
    local id = net.ReadUInt(16)
    local ok = net.ReadBool()
    local data = util.JSONToTable(net.ReadString()) or {}
    local cb = pending[id]
    pending[id] = nil
    if cb then cb(ok, data) end
end)

local function can(perm)
    return GA.MyAdmin and GA.HasPerm(GA.MyAdmin.perms, perm)
end

local function feedback(ok, data, successText)
    if ok then
        if data.message or successText then GA.ShowCard("gmAdmin", data.message or successText, GA.COLOR, 5) end
    else
        GA.ShowCard("gmAdmin", data.error or "Failed.", GA.COLOR_ERR, 6)
    end
end


-- =============================================
-- Small widgets
-- =============================================
local UI = GA.UI
local S = GA.S

local function styledButton(parent, text, onClick, accent)
    local b = vgui.Create("DButton", parent)
    b:SetText("")
    b.Label = text
    b.DoClick = onClick
    b.Paint = function(self, w, h)
        local col = accent or UI.BG_LIGHT
        if not self:IsEnabled() then
            col = Color(45, 47, 55)
        elseif self:IsHovered() then
            col = Color(math.min(col.r + 25, 255), math.min(col.g + 25, 255), math.min(col.b + 25, 255))
        end
        draw.RoundedBox(S(6), 0, 0, w, h, col)
        draw.SimpleText(self.Label, "gmAdmin_Small", w / 2, h / 2, self:IsEnabled() and UI.TEXT or UI.MUTED, TEXT_ALIGN_CENTER, TEXT_ALIGN_CENTER)
    end
    return b
end

--- Asks for one or more text values, cb(values)
local function prompt(title, fields, cb)
    local p = vgui.Create("DFrame")
    local w = math.min(S(460), ScrW() * 0.9)
    local pad = S(14)
    local fieldH = S(34)
    p:SetSize(w, S(56) + #fields * (fieldH + S(30)) + S(54))
    p:Center()
    p:SetTitle("")
    p:MakePopup()
    p:SetDraggable(true)
    p.Paint = function(self, pw, ph)
        draw.RoundedBox(S(8), 0, 0, pw, ph, UI.BG)
        draw.SimpleText(title, "gmAdmin_Title", pad, S(14), UI.TEXT)
    end
    local entries = {}
    local y = S(52)
    for i, field in ipairs(fields) do
        local label = vgui.Create("DLabel", p)
        label:SetPos(pad, y)
        label:SetFont("gmAdmin_Small")
        label:SetTextColor(UI.MUTED)
        label:SetText(field.label)
        label:SizeToContents()
        y = y + S(22)
        local e = vgui.Create("DTextEntry", p)
        e:SetPos(pad, y)
        e:SetSize(w - pad * 2, fieldH)
        e:SetFont("gmAdmin_Small")
        e:SetValue(field.default or "")
        e:SetPlaceholderText(field.placeholder or "")
        entries[i] = e
        y = y + fieldH + S(8)
    end
    local ok = styledButton(p, "OK", function()
        local values = {}
        for i, e in ipairs(entries) do values[i] = e:GetValue() end
        p:Remove()
        cb(values)
    end, GA.COLOR)
    ok:SetPos(w - pad - S(110), p:GetTall() - S(48))
    ok:SetSize(S(110), S(34))
    local cancel = styledButton(p, "Cancel", function() p:Remove() end)
    cancel:SetPos(w - pad - S(230), p:GetTall() - S(48))
    cancel:SetSize(S(110), S(34))
    if entries[1] then entries[1]:RequestFocus() end
end


-- =============================================
-- Main menu
-- =============================================
local function buildPlayersTab(parent)
    local pad = S(12)
    local panel = vgui.Create("DPanel", parent)
    panel.Paint = nil

    local list = vgui.Create("DListView", panel)
    list:SetMultiSelect(false)
    list:AddColumn("#"):SetFixedWidth(S(50))
    list:AddColumn("Name")
    list:AddColumn("HP"):SetFixedWidth(S(60))
    list:AddColumn("Ping"):SetFixedWidth(S(60))
    list:SetDataHeight(S(26))

    local actionsPanel = vgui.Create("DScrollPanel", panel)
    local selected

    local function refresh()
        GA.MenuRequest("players", {}, function(ok, data)
            if not IsValid(list) or not ok then return end
            list:Clear()
            for _, p in ipairs(data.players or {}) do
                local tags = (p.admin and " [admin]" or "") .. (p.bot and " [bot]" or "") .. (p.frozen and " [frozen]" or "")
                local line = list:AddLine(p.id, p.name .. tags, p.alive and p.health or "dead", p.ping)
                line.playerData = p
                if selected and selected.id == p.id then list:SelectItem(line) end
            end
        end)
    end
    list.OnRowSelected = function(_, _, line) selected = line.playerData end

    local function withTarget(fn)
        return function()
            if not selected then return GA.ShowCard("gmAdmin", "Select a player first.", GA.COLOR_WARN, 4) end
            fn(selected)
        end
    end

    local buttons = {
        { "Go to", "players.teleport", withTarget(function(p) GA.MenuRequest("goto", { target = p.id }, feedback) end) },
        { "Bring", "players.teleport", withTarget(function(p) GA.MenuRequest("bring", { target = p.id }, feedback) end) },
        { "Spectate", "players.spectate", withTarget(function(p) GA.MenuRequest("spectate", { target = p.id }, feedback) end) },
        { "Freeze / unfreeze", "players.freeze", withTarget(function(p) GA.MenuRequest("freeze", { target = p.id }, function(ok, d) feedback(ok, d) refresh() end) end) },
        { "Heal / revive", "players.heal", withTarget(function(p) GA.MenuRequest("heal", { target = p.id }, function(ok, d) feedback(ok, d, "Healed " .. p.name) refresh() end) end) },
        { "Slay", "players.troll", withTarget(function(p) GA.MenuRequest("slay", { target = p.id }, function(ok, d) feedback(ok, d) refresh() end) end) },
        { "Direct message", "players.direct_message", withTarget(function(p)
            prompt("Message " .. p.name, { { label = "Message" } }, function(v)
                GA.MenuRequest("dm", { target = p.id, message = v[1] }, function(ok, d) feedback(ok, d, "Message sent.") end)
            end)
        end) },
        { "Warn", "players.warn", withTarget(function(p)
            prompt("Warn " .. p.name, { { label = "Reason" } }, function(v)
                GA.MenuRequest("warn", { target = p.id, reason = v[1] }, function(ok, d) feedback(ok, d, "Player warned.") end)
            end)
        end) },
        { "Kick", "players.kick", withTarget(function(p)
            prompt("Kick " .. p.name, { { label = "Reason" } }, function(v)
                GA.MenuRequest("kick", { target = p.id, reason = v[1] }, function(ok, d) feedback(ok, d, "Player kicked.") refresh() end)
            end)
        end), GA.COLOR_WARN },
        { "Ban", "players.ban", withTarget(function(p)
            prompt("Ban " .. p.name, {
                { label = "Duration (eg. 2 hours, 3 days, permanent)", default = "1 day" },
                { label = "Reason" },
            }, function(v)
                GA.MenuRequest("ban", { target = p.id, duration = v[1], reason = v[2] }, function(ok, d) feedback(ok, d, "Player banned.") refresh() end)
            end)
        end), GA.COLOR_ERR },
    }

    local btnObjs = {}
    for _, def in ipairs(buttons) do
        local b = styledButton(actionsPanel, def[1], def[3], def[4])
        b:SetEnabled(can(def[2]))
        b:Dock(TOP)
        b:DockMargin(0, 0, 0, S(6))
        b:SetTall(S(34))
        btnObjs[#btnObjs + 1] = b
    end

    panel.PerformLayout = function(self, w, h)
        local actionsW = math.max(S(190), w * 0.28)
        list:SetPos(0, 0)
        list:SetSize(w - actionsW - pad, h)
        actionsPanel:SetPos(w - actionsW, 0)
        actionsPanel:SetSize(actionsW, h)
    end

    refresh()
    timer.Create("gmAdmin_MenuRefresh", 3, 0, function()
        if not IsValid(panel) then timer.Remove("gmAdmin_MenuRefresh") return end
        refresh()
    end)
    return panel
end

local function buildServerTab(parent)
    local panel = vgui.Create("DScrollPanel", parent)
    local defs = {
        { "Send announcement", "announcement", function()
            prompt("Announcement to everyone", { { label = "Message" } }, function(v)
                GA.MenuRequest("announce", { message = v[1] }, feedback)
            end)
        end },
        { "Heal everyone", "players.heal", function() GA.MenuRequest("healAll", {}, function(ok, d) feedback(ok, d, "Everyone healed.") end) end },
        { "Clean up the map", "menu.clear_area", function() GA.MenuRequest("cleanup", {}, function(ok, d) feedback(ok, d, "Map cleaned up.") end) end },
        { "Toggle noclip", "players.playermode", function() GA.MenuRequest("noclip", {}, feedback) end },
        { "Toggle god mode", "players.playermode", function() GA.MenuRequest("god", {}, feedback) end },
        { "Stop spectating", "players.spectate", function() GA.MenuRequest("spectate", {}, feedback) end },
    }
    for _, def in ipairs(defs) do
        local b = styledButton(panel, def[1], def[3])
        b:SetEnabled(can(def[2]))
        b:Dock(TOP)
        b:DockMargin(0, 0, 0, S(8))
        b:SetTall(S(40))
    end
    return panel
end

function GA.OpenMenu()
    if IsValid(frame) then frame:Remove() return end
    if not GA.MyAdmin then return end
    local w = math.min(math.max(ScrW() * 0.55, S(720)), ScrW() * 0.95)
    local h = math.min(math.max(ScrH() * 0.6, S(480)), ScrH() * 0.9)
    local pad = S(14)

    frame = vgui.Create("DFrame")
    frame:SetSize(w, h)
    frame:Center()
    frame:SetTitle("")
    frame:MakePopup()
    frame:SetSizable(true)
    frame:SetMinWidth(S(560))
    frame:SetMinHeight(S(380))
    frame.Paint = function(self, fw, fh)
        draw.RoundedBox(S(10), 0, 0, fw, fh, UI.BG)
        draw.SimpleText("gmAdmin", "gmAdmin_Title", pad, S(12), GA.COLOR)
        draw.SimpleText(GA.MyAdmin and GA.MyAdmin.name or "", "gmAdmin_Small", pad + S(100), S(16), UI.MUTED)
    end

    local sheet = vgui.Create("DPropertySheet", frame)
    sheet:Dock(FILL)
    sheet:DockMargin(pad - S(5), S(20), pad - S(5), pad - S(5))
    sheet.Paint = nil
    sheet:AddSheet("Players", buildPlayersTab(sheet), "icon16/group.png")
    sheet:AddSheet("Server & self", buildServerTab(sheet), "icon16/server.png")
    hook.Run("gmAdmin_BuildMenu", sheet, frame)
end

net.Receive(GA.NET.openMenu, function() GA.OpenMenu() end)
