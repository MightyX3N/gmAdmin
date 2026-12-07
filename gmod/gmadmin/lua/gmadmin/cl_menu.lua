-- In-game admin menu (!gmadmin / !tx in chat, or the gmadmin console command).
-- A copy of txAdmin's in-game menu: Main and Players tabs, the player window (Actions, Info,
-- IDs, History, Ban) and input dialogs. Everything is drawn here; the only Derma parts are
-- text boxes for typing, which are drawn by us too.
local GA = GMADMIN
local TH = GA.Theme
local S = GA.S
local F = GA.Font

GA.MyAdmin = GA.MyAdmin or false -- { name, perms } when authenticated
local menuEnabled = true
local pending = {}
local reqCounter = 0

local M = {
    visible = false,
    alpha = 0,
    page = 1,          -- 1 = Main, 2 = Players
    sel = 1,           -- selected main page item
    opt = {},          -- selected option of each multi-action item
    listScroll = 0,
    regions = {},
    entries = {},
    frame = 0,
    players = {},
    playersAt = 0,
    gridScroll = 0,
    search = "",
    filter = 1,
    sort = 1,
    modal = nil,
    modalOnly = false,
    dialog = nil,
    popup = nil,
    playerMode = "normal",
}
GA.Menu = M

local function can(perm)
    return GA.MyAdmin and GA.HasPerm(GA.MyAdmin.perms, perm) or false
end

local function T(key, vars)
    return GA.T("nui_menu." .. key, vars)
end

local function sndMove() surface.PlaySound("ui/buttonrollover.wav") end
local function sndEnter() surface.PlaySound("ui/buttonclick.wav") end

-- =============================================
-- Server communication
-- =============================================
net.Receive(GA.NET.setAdmin, function()
    local isAdmin = net.ReadBool()
    local name = net.ReadString()
    local perms = util.JSONToTable(net.ReadString()) or {}
    local reason = net.ReadString()
    menuEnabled = net.ReadBool()
    local len = net.ReadUInt(32)
    if len > 0 then
        local data = util.JSONToTable(util.Decompress(net.ReadData(len)) or "")
        if istable(data) then
            if istable(data.phrases) then GA.Phrases = data.phrases end
            GA.AdminPermissions = istable(data.permissions) and data.permissions or {}
            GA.MapEnabled = data.mapEnabled == true
        end
    end
    if isAdmin then
        GA.MyAdmin = { name = name, perms = perms }
    else
        GA.MyAdmin = false
        if M.visible then M.Close(true) end
        if reason ~= "" and reason ~= "nui_admin_not_found" and reason ~= "admin not found" then
            MsgC(GA.COLOR, "[gmAdmin] ", color_white, "Admin auth: " .. reason .. "\n")
        end
    end
end)

-- Something on the server has a map (GMADMIN.Map): the Teleport item gets Waypoint
net.Receive(GA.NET.mapState, function()
    GA.MapEnabled = net.ReadBool()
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

--- Runs an action and shows one notification: successText (or the server's message) or the error
local function run(action, args, successText, after)
    GA.MenuRequest(action, args, function(ok, data)
        if ok then
            local msg = data.message or successText
            if msg then GA.Notice(msg) end
        else
            GA.Notice(data.error or T("misc.unknown_error"), "error")
        end
        if after then after(ok, data) end
    end)
end

-- =============================================
-- Immediate-mode helpers: every frame draws everything and registers click regions
-- =============================================
local LAYER_PAGE, LAYER_MODAL, LAYER_DIALOG, LAYER_POPUP = 1, 2, 3, 4
local drawLayer, topLayer = LAYER_PAGE, LAYER_PAGE

local function region(x, y, w, h, t)
    t.x, t.y, t.w, t.h, t.layer = x, y, w, h, drawLayer
    M.regions[#M.regions + 1] = t
    return t
end

local function hovered(x, y, w, h)
    if drawLayer < topLayer then return false end
    local mx, my = gui.MousePos()
    return mx >= x and my >= y and mx < x + w and my < y + h
end

--- A text box (the only Derma control used), drawn by us
local function textEntry(id, x, y, w, h, opts)
    local e = M.entries[id]
    if not IsValid(e) then
        e = vgui.Create("DTextEntry", M.panel)
        e:SetPaintBackground(false)
        e:SetDrawLanguageID(false)
        e:SetUpdateOnType(true)
        e:SetMultiline(opts.multiline == true)
        if opts.numeric then e:SetNumeric(true) end
        e:SetValue(opts.value or "")
        e.Paint = function(self, pw, ph)
            self:DrawTextEntryText(TH.text, Color(TH.primary.r, TH.primary.g, TH.primary.b, 120), TH.text)
        end
        e.OnEnter = function(self)
            if self.gmOpts and self.gmOpts.onEnter then self.gmOpts.onEnter(self:GetValue()) end
        end
        e.OnValueChange = function(self, val)
            if self.gmOpts and self.gmOpts.onChange then self.gmOpts.onChange(val) end
        end
        M.entries[id] = e
        if opts.focus then
            timer.Simple(0, function() if IsValid(e) then e:RequestFocus() end end)
        end
    end
    e.gmOpts = opts
    e:SetFont(opts.font or F(16))
    e:SetPos(x, y)
    e:SetSize(w, h)
    e:SetVisible(drawLayer >= topLayer)
    e:SetAlpha(255 * M.alpha)
    e.gmUsed = M.frame
    return e
end

local function dropEntry(id)
    if IsValid(M.entries[id]) then M.entries[id]:Remove() end
    M.entries[id] = nil
end

local function dropEntriesWith(prefix)
    for id in pairs(M.entries) do
        if id:sub(1, #prefix) == prefix then dropEntry(id) end
    end
end

local function withAlpha(col, a)
    return Color(col.r, col.g, col.b, (col.a or 255) * a)
end

--- MUI outlined button. Returns its width.
local function outlinedButton(text, x, y, opts)
    opts = opts or {}
    local font = F(opts.small and 11 or 14, 500)
    text = string.upper(text)
    local tw = GA.TextSize(text, font)
    local padX = S(opts.small and 6 or 15)
    local w = math.max(tw + padX * 2 + S(opts.small and 0 or 2), S(opts.small and 40 or 64))
    local h = S(opts.small and 22 or 36)
    local col = opts.color or TH.primary
    local enabled = opts.enabled ~= false
    local hov = enabled and hovered(x, y, w, h)
    local bg = opts.bg or TH.bg
    if enabled then
        GA.OutlineBox(S(4), x, y, w, h, hov and col or withAlpha(col, 0.5), hov and Color(
            bg.r + (col.r - bg.r) * 0.08, bg.g + (col.g - bg.g) * 0.08, bg.b + (col.b - bg.b) * 0.08) or bg)
        GA.SpacedText(text, font, x + w / 2, y + (h - select(2, GA.TextSize(text, font))) / 2, col, S(opts.small and 0.4 or 0.6), TEXT_ALIGN_CENTER)
        region(x, y, w, h, { click = function() sndEnter() opts.onClick() end })
    else
        GA.OutlineBox(S(4), x, y, w, h, TH.disabledBorder, bg)
        GA.SpacedText(text, font, x + w / 2, y + (h - select(2, GA.TextSize(text, font))) / 2, TH.disabledText, S(0.6), TEXT_ALIGN_CENTER)
    end
    return w, h
end

--- MUI contained button (the ban button)
local function containedButton(text, x, y, col, onClick)
    local font = F(14, 500)
    text = string.upper(text)
    local tw, th = GA.TextSize(text, font)
    local w, h = math.max(tw + S(32), S(64)), S(36)
    local hov = hovered(x, y, w, h)
    GA.Box(S(4), x, y, w, h, hov and Color(col.r * 0.8, col.g * 0.8, col.b * 0.8) or col)
    GA.SpacedText(text, font, x + w / 2, y + (h - th) / 2, TH.text, S(0.6), TEXT_ALIGN_CENTER)
    region(x, y, w, h, { click = function() sndEnter() onClick() end })
    return w, h
end

--- MUI text button (dialog actions)
local function textButton(text, x, y, col, onClick, alignRight)
    local font = F(14, 500)
    text = string.upper(text)
    local tw, th = GA.TextSize(text, font)
    local w, h = math.max(tw + S(16), S(64)), S(36)
    if alignRight then x = x - w end
    if hovered(x, y, w, h) then GA.Box(S(4), x, y, w, h, withAlpha(col, 0.08)) end
    GA.SpacedText(text, font, x + w / 2, y + (h - th) / 2, col, S(0.6), TEXT_ALIGN_CENTER)
    region(x, y, w, h, { click = function() sndEnter() onClick() end })
    return w, h
end

--- MUI standard (underlined) text field label/underline around a text entry
local function standardField(id, x, y, w, opts)
    local h = S(48)
    local labelFont = F(16)
    local e = M.entries[id]
    local focused = IsValid(e) and e:HasFocus()
    local value = IsValid(e) and e:GetValue() or (opts.value or "")
    local shrink = focused or value ~= "" or opts.alwaysShrink
    local ix = x
    if opts.icon then
        GA.Icon(opts.icon, x, y + S(16) + S(4), S(24), TH.textSecondary)
        ix = x + S(32)
    end
    if opts.label then
        if shrink then
            GA.Text(opts.label, F(12), x, y, focused and TH.primary or TH.textSecondary)
        else
            GA.Text(opts.label, labelFont, ix, y + S(16) + S(4), TH.textSecondary)
        end
    end
    local entryY = y + S(16)
    local entryH = S(32)
    if opts.readonly then
        GA.Text(GA.Ellipsis(opts.display or "", labelFont, w - (ix - x) - S(24)), labelFont, ix, entryY + S(4), TH.text)
        GA.Icon("arrow_drop_down", x + w - S(24), entryY + S(4), S(24), TH.text)
        if hovered(x, y, w, h) then
            surface.SetDrawColor(TH.text)
            surface.DrawRect(x, y + h - S(2), w, S(2))
        else
            surface.SetDrawColor(TH.inputLine)
            surface.DrawRect(x, y + h - 1, w, 1)
        end
        region(x, y, w, h, { click = opts.onClick })
        return h
    end
    textEntry(id, ix, entryY, w - (ix - x), entryH, opts)
    if focused then
        surface.SetDrawColor(TH.primary)
        surface.DrawRect(x, y + h - S(2), w, S(2))
    else
        surface.SetDrawColor(TH.inputLine)
        surface.DrawRect(x, y + h - 1, w, 1)
    end
    if not shrink and not opts.label and opts.placeholder and value == "" then
        GA.Text(opts.placeholder, labelFont, ix + S(3), entryY + S(4), withAlpha(TH.text, 0.42))
    end
    return h
end

--- MUI outlined text field (with the label on the border)
local function outlinedField(id, x, y, w, h, opts)
    local e = M.entries[id]
    local focused = IsValid(e) and e:HasFocus()
    local value = IsValid(e) and e:GetValue() or (opts.value or "")
    local shrink = focused or value ~= "" or opts.readonly
    local borderCol = focused and TH.primary or (hovered(x, y, w, h) and TH.text or Color(255, 255, 255, 59))
    local thick = focused and S(2) or 1
    GA.OutlineBox(S(4), x, y, w, h, borderCol, opts.bg or TH.bg, thick)
    local font = F(16)
    local _, lineH = GA.TextSize("Ag", font)
    if opts.readonly then
        GA.Text(GA.Ellipsis(opts.display or "", font, w - S(14) - S(32)), font, x + S(14), y + (h - lineH) / 2, opts.noArrow and TH.textSecondary or TH.text)
        if not opts.noArrow then
            GA.Icon("arrow_drop_down", x + w - S(32), y + (h - S(24)) / 2, S(24), TH.text)
            region(x, y, w, h, { click = opts.onClick })
        end
    else
        local padY = opts.multiline and S(16) or (h - lineH) / 2
        textEntry(id, x + S(12), y + padY - S(2), w - S(24), h - padY * 2 + S(4), opts)
    end
    if opts.label then
        if shrink then
            local lf = F(12)
            local lw, lh = GA.TextSize(opts.label, lf)
            surface.SetDrawColor(opts.bg or TH.bg)
            surface.DrawRect(x + S(9), y - 1, lw + S(10), thick + 2)
            GA.Text(opts.label, lf, x + S(14), y - lh / 2, focused and TH.primary or TH.textSecondary)
        else
            local ly = opts.multiline and S(16) or (h - lineH) / 2
            GA.Text(opts.label, font, x + S(14), y + ly, TH.textSecondary)
        end
    end
end

-- =============================================
-- Dropdown popup (MUI Menu) and input dialog
-- =============================================
local function openPopup(x, y, w, items, selected, onPick)
    M.popup = { x = x, y = y, w = w, items = items, selected = selected, onPick = onPick }
end

--- txAdmin's input dialog: title, description, one text field, suggestions, Cancel / Submit
function GA.OpenDialog(d)
    dropEntriesWith("dialog")
    M.dialog = d
end

local function closeDialog()
    M.dialog = nil
    dropEntriesWith("dialog")
end

local function submitDialog(value)
    local d = M.dialog
    if not d then return end
    value = string.Trim(value or "")
    if value == "" then
        return GA.Notice(T("misc.dialog_empty_input"), "error")
    end
    closeDialog()
    d.onSubmit(value)
end

-- =============================================
-- Opening/closing
-- =============================================
function M.Close(instant)
    if not M.visible then return end
    M.visible = false
    M.closingAt = RealTime()
    M.popup = nil
    closeDialog()
    M.adminForm = nil
    M.modal = nil
    if instant and IsValid(M.panel) then M.panel:Remove() end
end

local function closeModal()
    M.modal = nil
    M.popup = nil
    dropEntriesWith("modal")
    if M.modalOnly then M.Close() end
end

local function openModal(p)
    dropEntriesWith("modal")
    M.modal = { id = p.id, name = p.name, tab = 1, loading = true }
    local id = p.id
    GA.MenuRequest("playerDetails", { target = id }, function(ok, data)
        if not M.modal or M.modal.id ~= id then return end
        M.modal.loading = false
        if ok and istable(data.player) then
            M.modal.details = data
            M.modal.note = data.player.notes or ""
            if IsValid(M.entries["modal_note"]) then M.entries["modal_note"]:SetValue(M.modal.note) end
        else
            M.modal.error = data.error or T("misc.unknown_error")
        end
    end)
end

local function refreshModal()
    if not M.modal then return end
    local tab = M.modal.tab
    local id, name = M.modal.id, M.modal.name
    openModal({ id = id, name = name })
    M.modal.tab = tab
end

-- =============================================
-- Main page items (txAdmin's list, with Garry's Mod versions of each action)
-- =============================================
local function closeMenu() M.Close() end

local function setPlayerMode(mode, successKey)
    GA.MenuRequest("playerMode", { mode = mode }, function(ok, data)
        if not ok then return GA.Notice(data.error or T("misc.unknown_error"), "error") end
        M.playerMode = data.mode or "normal"
        if M.playerMode == "normal" then
            GA.Notice(T("page_main.player_mode.normal.success"))
        else
            GA.Notice(T(successKey))
        end
    end)
end

local mainItems = {
    {
        title = function() return T("page_main.player_mode.title") end,
        perm = "players.playermode",
        actions = {
            { name = "page_main.player_mode.noclip.title", label = "page_main.player_mode.noclip.label", icon = "control_camera",
                run = function() setPlayerMode("noclip", "page_main.player_mode.noclip.success") end },
            { name = "page_main.player_mode.godmode.title", label = "page_main.player_mode.godmode.label", icon = "security",
                run = function() setPlayerMode("god", "page_main.player_mode.godmode.success") end },
            { name = "page_main.player_mode.superjump.title", label = "page_main.player_mode.superjump.label", icon = "airline_stops",
                run = function() setPlayerMode("superjump", "page_main.player_mode.superjump.success") end },
            { name = "page_main.player_mode.normal.title", label = "page_main.player_mode.normal.label", icon = "accessibility_new",
                run = function() setPlayerMode("normal", "page_main.player_mode.normal.success") end },
        },
    },
    {
        title = function() return T("page_main.teleport.title") end,
        perm = "players.teleport",
        actions = {
            { name = "page_main.teleport.waypoint.title", label = "page_main.teleport.waypoint.label", icon = "place",
                visible = function() return GA.MapEnabled end,
                run = function() run("tpWaypoint", {}, T("page_main.teleport.generic_success")) end },
            { name = "page_main.teleport.coords.title", label = "page_main.teleport.coords.label", icon = "gps_fixed",
                run = function()
                    GA.OpenDialog({
                        title = T("page_main.teleport.coords.dialog_title"),
                        description = T("page_main.teleport.coords.dialog_desc"),
                        placeholder = "340, 480, -12",
                        onSubmit = function(text)
                            local nums = {}
                            for n in text:gmatch("-?%d+%.?%d*") do nums[#nums + 1] = tonumber(n) end
                            if #nums ~= 3 then return GA.Notice(T("page_main.teleport.coords.dialog_error"), "error") end
                            run("tpCoords", { x = nums[1], y = nums[2], z = nums[3] }, T("page_main.teleport.generic_success"))
                        end,
                    })
                end },
            { name = "page_main.teleport.back.title", label = "page_main.teleport.back.label", icon = "restore",
                run = function() run("tpBack", {}, T("page_main.teleport.generic_success")) end },
            { name = "page_main.teleport.copy.title", label = "page_main.teleport.copy.label", icon = "file_copy",
                run = function()
                    local pos = LocalPlayer():GetPos()
                    SetClipboardText(("%.2f, %.2f, %.2f"):format(pos.x, pos.y, pos.z))
                    GA.Notice(T("common.copied"))
                end },
        },
    },
    {
        title = function() return T("page_main.vehicle.title") end,
        perm = "menu.vehicle",
        actions = {
            { name = "page_main.vehicle.spawn.title", label = "page_main.vehicle.spawn.label", icon = "directions_car",
                run = function()
                    GA.MenuRequest("vehicleList", {}, function(ok, data)
                        local names = ok and data.vehicles or {}
                        local suggestions = {}
                        for i = 1, math.min(#names, 3) do suggestions[i] = names[i] end
                        GA.OpenDialog({
                            title = T("page_main.vehicle.spawn.dialog_title"),
                            description = T("page_main.vehicle.spawn.dialog_desc"),
                            placeholder = names[1] or "Jeep",
                            suggestions = suggestions,
                            onSubmit = function(name)
                                run("vehicleSpawn", { name = name }, T("page_main.vehicle.spawn.dialog_success"))
                            end,
                        })
                    end)
                end },
            { name = "page_main.vehicle.delete.title", label = "page_main.vehicle.delete.label", icon = "delete_forever",
                run = function() run("vehicleDelete", {}, T("page_main.vehicle.delete.success")) end },
            { name = "page_main.vehicle.boost.title", label = "page_main.vehicle.boost.label", icon = "rocket_launch",
                run = function() run("vehicleBoost", {}, T("page_main.vehicle.boost.success")) end },
        },
    },
    {
        title = function() return T("page_main.heal.title") end,
        perm = "players.heal",
        actions = {
            { name = "page_main.heal.myself.title", label = "page_main.heal.myself.label", icon = "favorite",
                run = function() run("healSelf", {}, T("page_main.heal.myself.success_" .. math.random(0, 3))) end },
            { name = "page_main.heal.everyone.title", label = "page_main.heal.everyone.label", icon = "local_hospital",
                run = function() run("healAll", {}, T("page_main.heal.everyone.success")) end },
        },
    },
    {
        title = function() return T("page_main.announcement.title") end,
        label = "page_main.announcement.label",
        perm = "announcement",
        icon = "announcement",
        run = function()
            GA.OpenDialog({
                title = T("page_main.announcement.title"),
                description = T("page_main.announcement.dialog_desc"),
                placeholder = T("page_main.announcement.dialog_placeholder"),
                onSubmit = function(message)
                    -- No "sent" notice: the announcement itself shows up for everyone, us included
                    run("announce", { message = message })
                end,
            })
        end,
    },
    {
        title = function() return T("page_main.clear_area.title") end,
        label = "page_main.clear_area.label",
        perm = "menu.clear_area",
        icon = "center_focus_weak",
        run = function()
            GA.OpenDialog({
                title = T("page_main.clear_area.title"),
                description = T("page_main.clear_area.dialog_desc"),
                placeholder = "300",
                suggestions = { "50", "150", "300" },
                onSubmit = function(text)
                    local radius = tonumber(text)
                    if not radius or radius < 0 or radius > 300 then
                        return GA.Notice(T("page_main.clear_area.dialog_error"), "error")
                    end
                    run("clearArea", { radius = radius }, T("page_main.clear_area.dialog_success", { radius = radius }))
                end,
            })
        end,
    },
    {
        title = function() return T("page_main.player_ids.title") end,
        label = "page_main.player_ids.label",
        perm = "menu.viewids",
        icon = "groups",
        run = function()
            GA.ShowPlayerIds = not GA.ShowPlayerIds
            GA.Notice(T(GA.ShowPlayerIds and "page_main.player_ids.alert_show" or "page_main.player_ids.alert_hide"))
        end,
    },
    {
        title = function() return "Add Admin" end,
        rawLabel = "Give someone access to gmAdmin by their SteamID64",
        perm = "manage.admins",
        icon = "admin_panel_settings",
        run = function() GA.OpenAdminForm({}) end,
    },
}
GA.MenuItems = mainItems

--- Plugins/gamemodes can add main page items: { title = "..", label = "..", perm = "..", icon = "..", run = fn }
function GA.AddMenuItem(item)
    if isstring(item.title) then
        local t = item.title
        item.title = function() return t end
    end
    item.rawLabel = item.label
    item.label = nil
    mainItems[#mainItems + 1] = item
end

--- The options of a multi-action item that are available right now
local function getActions(item)
    local out = {}
    for _, a in ipairs(item.actions) do
        if not a.visible or a.visible() then out[#out + 1] = a end
    end
    return out
end

local function currentAction(item)
    local acts = getActions(item)
    local i = math.Clamp(M.opt[item] or 1, 1, #acts)
    M.opt[item] = i
    return acts[i]
end

local function itemLabel(item)
    if item.actions then
        return T(currentAction(item).label)
    end
    return item.rawLabel or (item.label and T(item.label)) or ""
end

local function activateItem(item)
    if not can(item.perm) and item.perm then
        return GA.Notice(T("misc.no_perms"), "error")
    end
    sndEnter()
    if item.actions then
        currentAction(item).run()
    else
        item.run()
    end
end

local function cycleOption(item, dir)
    if not item.actions then return end
    sndMove()
    local n = #getActions(item)
    M.opt[item] = ((M.opt[item] or 1) - 1 + dir) % n + 1
end

-- =============================================
-- Layout values (txAdmin's, in 1080p pixels)
-- =============================================
local BODY_X, BODY_Y = 40, 20
local MENU_W, MENU_PAD, MENU_PB = 325, 16, 8
local LOGO_H = 38
local TAB_H = 48
local LIST_MAX_H = 402
local ITEM_H = 42
local FADE_H = 20

local gradUp = Material("vgui/gradient-u")
local gradDown = Material("vgui/gradient-d")

local function drawTabs(x, y, w)
    local tabs = { "Main", "Players" }
    local font = F(14, 500)
    local tabW = S(100)
    local startX = x + (w - tabW * #tabs) / 2
    for i, name in ipairs(tabs) do
        local tx = startX + (i - 1) * tabW
        local active = M.page == i
        local hov = hovered(tx, y, tabW, S(TAB_H))
        local col = active and TH.primary or (hov and TH.text or TH.textSecondary)
        local _, th = GA.TextSize("A", font)
        GA.SpacedText(string.upper(name), font, tx + tabW / 2, y + (S(TAB_H) - th) / 2, col, S(1.4), TEXT_ALIGN_CENTER)
        if active then
            surface.SetDrawColor(TH.primary)
            surface.DrawRect(tx, y + S(TAB_H) - S(2), tabW, S(2))
        end
        region(tx, y, tabW, S(TAB_H), { click = function()
            if M.page ~= i then sndMove() M.page = i end
        end })
    end
end

local function drawMainList(x, y, w)
    local listH = math.min(S(16) + #mainItems * S(ITEM_H), S(LIST_MAX_H))
    local itemH = S(ITEM_H)
    -- keep the selected item in view
    local selTop = S(8) + (M.sel - 1) * itemH
    if selTop - M.listScroll < 0 then M.listScroll = selTop - S(8) end
    if selTop + itemH - M.listScroll > listH then M.listScroll = selTop + itemH - listH + S(8) end
    M.listScroll = math.Clamp(M.listScroll, 0, math.max(S(16) + #mainItems * itemH - listH, 0))

    render.SetScissorRect(x, y, x + w, y + listH, true)
    local iy = y + S(8) - M.listScroll
    local fText = F(16)
    for i, item in ipairs(mainItems) do
        local allowed = not item.perm or can(item.perm)
        local selected = M.sel == i
        local alpha = allowed and 1 or 0.35
        local hov = hovered(x, iy, w, itemH) and iy >= y and iy + itemH <= y + listH
        if selected then
            GA.OutlineBox(S(10), x, iy, w, itemH, TH.selectedBorder, Color(44, 49, 53))
        elseif hov then
            GA.Box(S(10), x, iy, w, itemH, Color(255, 255, 255, 20))
        end
        local icon = item.icon
        local title = item.title()
        local optName
        if item.actions then
            local a = currentAction(item)
            icon = a.icon or icon
            optName = T(a.name)
        end
        local _, th = GA.TextSize("Ag", fText)
        GA.Icon(icon, x + S(16), iy + (itemH - S(24)) / 2, S(24), withAlpha(TH.textSecondary, alpha))
        local tx = x + S(16) + S(56)
        if optName then
            local head = title .. ": "
            GA.Text(head, fText, tx, iy + (itemH - th) / 2, withAlpha(TH.text, alpha))
            GA.Text(optName, fText, tx + GA.TextSize(head, fText), iy + (itemH - th) / 2, withAlpha(TH.textSecondary, alpha))
            GA.Icon("code", x + w - S(16) - S(24), iy + (itemH - S(24)) / 2, S(24), withAlpha(TH.textSecondary, alpha))
            region(x + w - S(56), iy, S(56), itemH, { click = function() M.sel = i cycleOption(item, 1) end })
        else
            GA.Text(title, fText, tx, iy + (itemH - th) / 2, withAlpha(TH.text, alpha))
        end
        region(x, math.max(iy, y), w, math.min(itemH, y + listH - iy), {
            click = function()
                if M.sel ~= i then M.sel = i sndMove() end
                activateItem(item)
            end,
            rclick = function() M.sel = i cycleOption(item, 1) end,
        })
        iy = iy + itemH
    end
    render.SetScissorRect(0, 0, 0, 0, false)

    -- Fades and the "more below" arrow
    if M.sel > 1 then
        surface.SetMaterial(gradDown)
        surface.SetDrawColor(TH.bg)
        surface.DrawTexturedRect(x, y, w, S(FADE_H))
    end
    if M.sel < 6 then
        surface.SetMaterial(gradUp)
        surface.SetDrawColor(TH.bg)
        surface.DrawTexturedRect(x, y + listH - S(FADE_H), w, S(FADE_H))
    end
    GA.Icon("expand_more", x + w / 2 - S(12), y + listH, S(24), TH.textSecondary)
    region(x, y, w, listH, { wheel = function(d) M.listScroll = M.listScroll - d * itemH end, passthrough = true })
    return listH + S(24)
end

local function drawTooltip(cx, y, text)
    local font = F(12)
    local maxW = S(300) - S(20)
    local lines = GA.Wrap(text, font, maxW)
    local _, lh = GA.TextSize("Ag", font)
    lh = math.max(lh, S(20))
    local tw = 0
    for _, l in ipairs(lines) do tw = math.max(tw, GA.TextSize(l, font)) end
    local w, h = tw + S(20), #lines * lh + S(20)
    local top = y + S(14)
    GA.ArrowUp(cx, top - S(8), S(16), S(8), TH.bg)
    GA.Box(S(10), cx - w / 2, top, w, h, TH.bg)
    for i, l in ipairs(lines) do
        GA.Text(l, font, cx, top + S(10) + (i - 1) * lh + (lh - select(2, GA.TextSize("Ag", font))) / 2, TH.text, TEXT_ALIGN_CENTER)
    end
end

--- The menu box (logo, version, tabs and, on the Main tab, the list). Returns its bottom.
local function drawMenuBox()
    local x, y, w = S(BODY_X), S(BODY_Y), S(MENU_W)
    local inner = w - S(MENU_PAD) * 2
    local fVer = F(12, 500)
    local _, verH = GA.TextSize("v0", fVer)
    -- padding, logo, version line under it, tabs
    local h = S(MENU_PAD) + S(8) + S(LOGO_H) + S(2) + verH + S(TAB_H)
    if M.page == 1 then
        h = h + math.min(S(16) + #mainItems * S(ITEM_H), S(LIST_MAX_H)) + S(24)
    end
    h = h + S(MENU_PB)
    region(x, y, w, h, { block = true })
    GA.Box(S(15), x, y, w, h, TH.bg)
    local cy = y + S(MENU_PAD) + S(8)
    local logoW = GA.DrawLogo(x + w / 2, cy, S(LOGO_H))
    -- txAdmin tucks the version under the right end of its logo; gmAdmin's logo fills
    -- its whole height, so the version gets its own line there
    cy = cy + S(LOGO_H) + S(2)
    GA.Text("v" .. (GA.AddonVersion or ""), fVer, x + w / 2 + logoW / 2, cy, TH.textSecondary, TEXT_ALIGN_RIGHT)
    cy = cy + verH
    drawTabs(x + S(MENU_PAD), cy, inner)
    cy = cy + S(TAB_H)
    if M.page == 1 then
        drawMainList(x + S(MENU_PAD), cy, inner)
    end
    return x, y, w, h
end

-- =============================================
-- Players page
-- =============================================
local FILTERS = {
    { key = "page_players.filter.no_filter", fn = function() return true end },
    { key = "page_players.filter.is_admin", fn = function(p) return p.admin end },
    { key = "page_players.filter.is_injured", fn = function(p) return not p.alive or p.health <= 50 end },
    { key = "page_players.filter.in_vehicle", fn = function(p) return p.vehicle end },
}
local SORTS = {
    { label = function() return T("page_players.sort.id") .. " (" .. T("page_players.sort.joined_first") .. ")" end, fn = function(a, b) return a.id < b.id end },
    { label = function() return T("page_players.sort.id") .. " (" .. T("page_players.sort.joined_last") .. ")" end, fn = function(a, b) return a.id > b.id end },
    { label = function() return T("page_players.sort.distance") .. " (" .. T("page_players.sort.closest") .. ")" end, fn = function(a, b) return a.dist < b.dist end },
    { label = function() return T("page_players.sort.distance") .. " (" .. T("page_players.sort.farthest") .. ")" end, fn = function(a, b) return a.dist > b.dist end },
}

local function refreshPlayers()
    M.playersAt = RealTime()
    GA.MenuRequest("players", {}, function(ok, data)
        if not ok then return end
        M.players = data.players or {}
        M.maxPlayers = data.maxPlayers
    end)
end

local function filteredPlayers()
    local me = LocalPlayer()
    local myPos = IsValid(me) and me:GetPos() or Vector()
    local search = string.lower(string.Trim(M.search))
    local out = {}
    for _, p in ipairs(M.players) do
        p.dist = p.pos and myPos:Distance(Vector(p.pos[1], p.pos[2], p.pos[3])) / 52.49 or -1
        local matches = search == ""
            or string.find(string.lower(p.name), search, 1, true)
            or tostring(p.id) == search
        if matches and FILTERS[M.filter].fn(p) then out[#out + 1] = p end
    end
    table.sort(out, SORTS[M.sort].fn)
    return out
end

local function formatDistance(m)
    if m < 0 then return "?? m" end
    if m >= 1000 then return ("%.1f km"):format(m / 1000) end
    return math.Round(m) .. " m"
end

local function healthColors(val)
    if val == -1 then return Color(74, 66, 67), Color(74, 66, 67) end
    if val <= 20 then return Color(74, 21, 27), Color(206, 61, 80) end
    if val <= 60 then return Color(98, 77, 24), Color(255, 202, 68) end
    return Color(9, 112, 82), Color(51, 170, 137)
end

local function drawPlayerCard(p, x, y, w)
    local pad = S(20)
    local h = pad + S(28) + S(5) + S(5) + pad
    local hov = hovered(x, y, w, h)
    GA.Box(S(10), x, y, w, h, hov and Color(57, 61, 64) or TH.paper)
    local fText = F(16)
    local _, th = GA.TextSize("Ag", fText)
    local rowY = y + pad + (S(28) - th) / 2
    local cx = x + pad
    GA.Icon(p.vehicle and "drive_eta" or "directions_walk", cx, y + pad + S(2), S(24), TH.primary)
    cx = cx + S(24) + S(7)
    local idText = tostring(p.id)
    GA.Text(idText, fText, cx, rowY, TH.textSecondary)
    cx = cx + GA.TextSize(idText, fText) + S(5)
    GA.Text("|", fText, cx, rowY, TH.textSecondary)
    cx = cx + GA.TextSize("|", fText) + S(5)
    local distText = formatDistance(p.dist or -1)
    local distW = GA.TextSize(distText, fText)
    if p.admin then
        GA.Icon("security", cx, rowY + (th - S(18)) / 2, S(18), TH.primary)
        cx = cx + S(22)
    end
    local nameMax = x + w - pad - distW - S(7) - cx
    local name = GA.Ellipsis(p.name, fText, nameMax)
    GA.Text(name, fText, cx, rowY, TH.text)
    cx = cx + GA.TextSize(name, fText) + S(7)
    GA.Text(distText, fText, cx, rowY, TH.textSecondary)
    -- health bar
    local healthVal = p.alive and math.Clamp(math.Round(p.health / math.max(p.maxHealth or 100, 1) * 100), 0, 100) or 0
    local bgCol, fgCol = healthColors(healthVal)
    local by = y + pad + S(28) + S(5)
    GA.Box(S(3), x + pad, by, w - pad * 2, S(5), bgCol)
    GA.Box(S(3), x + pad, by, (w - pad * 2) * healthVal / 100, S(5), fgCol)
    region(x, y, w, h, { click = function() sndEnter() openModal(p) end })
    return h
end

local function drawPlayersPage(top)
    local x = S(BODY_X)
    local y = top + S(16)
    local w = ScrW() - S(BODY_X) * 2
    local h = ScrH() - S(BODY_Y) - S(80) - y
    if h < S(200) then h = ScrH() - S(BODY_Y) - y end
    GA.Box(S(15), x, y, w, h, TH.bg)
    region(x, y, w, h, { block = true })

    if RealTime() - M.playersAt > 1 then refreshPlayers() end
    local list = filteredPlayers()

    -- Header
    local hx, hy = x + S(32) + S(16), y + S(32)
    GA.Text(T("page_players.misc.online_players"), F(24, 600), hx, hy, TH.primary)
    local count = ("%d/%d %s"):format(#M.players, M.maxPlayers or game.MaxPlayers(), T("page_players.misc.players"))
    GA.Text(count, F(16, 500), hx, hy + S(32), TH.textSecondary)

    -- Search, filter and sort fields on the right
    local fieldY = y + S(32) + S(4)
    local filterLabel = T(FILTERS[M.filter].key)
    local sortLabel = SORTS[M.sort].label()
    local fieldFont = F(16)
    local function fieldW(longest) return math.max(S(150), S(32) + GA.TextSize(longest, fieldFont) + S(32)) end
    local longestFilter, longestSort = "", ""
    for _, f in ipairs(FILTERS) do if #T(f.key) > #longestFilter then longestFilter = T(f.key) end end
    for _, s in ipairs(SORTS) do if #s.label() > #longestSort then longestSort = s.label() end end
    local sortW, filterW, searchW = fieldW(longestSort), fieldW(longestFilter), S(180)
    local fx = x + w - S(32) - sortW
    standardField("page_sort", fx, fieldY, sortW, {
        icon = "swap_vert", label = T("page_players.sort.label"), readonly = true, display = sortLabel, alwaysShrink = true,
        onClick = function()
            local items = {}
            for i, s in ipairs(SORTS) do items[i] = s.label() end
            openPopup(fx, fieldY + S(48), sortW, items, M.sort, function(i) M.sort = i end)
        end,
    })
    fx = fx - S(24) - filterW
    local filterX = fx
    standardField("page_filter", fx, fieldY, filterW, {
        icon = "filter_alt", label = T("page_players.filter.label"), readonly = true, display = filterLabel, alwaysShrink = true,
        onClick = function()
            local items = {}
            for i, f in ipairs(FILTERS) do items[i] = T(f.key) end
            openPopup(filterX, fieldY + S(48), filterW, items, M.filter, function(i) M.filter = i end)
        end,
    })
    fx = fx - S(24) - searchW
    standardField("page_search", fx, fieldY, searchW, {
        icon = "search", label = T("page_players.misc.search"), font = fieldFont,
        onChange = function(val) M.search = val M.gridScroll = 0 end,
    })

    -- Grid of player cards
    local gx = x + S(32)
    local gy = y + S(32) + S(64) + S(8)
    local gw = w - S(64)
    local gh = y + h - S(16) - gy
    if #list == 0 then
        local text = T("page_players.misc.zero_players")
        local font = F(20, 300)
        local tw, th = GA.TextSize(text, font)
        local total = S(35) + S(16) + tw
        local cx = gx + gw / 2 - total / 2
        GA.Icon("error", cx, gy + gh / 2 - S(35) / 2, S(35), TH.textSecondary)
        GA.Text(text, font, cx + S(35) + S(16), gy + gh / 2 - th / 2, TH.textSecondary)
        return
    end
    local cols = math.max(1, math.floor(gw / S(300)))
    local cellW = gw / cols
    local cellH = S(78) + S(16)
    local rows = math.ceil(#list / cols)
    local contentH = rows * cellH
    M.gridScroll = math.Clamp(M.gridScroll, 0, math.max(contentH - gh, 0))
    render.SetScissorRect(gx, gy, gx + gw, gy + gh, true)
    for i, p in ipairs(list) do
        local col = (i - 1) % cols
        local row = math.floor((i - 1) / cols)
        local cx = gx + col * cellW + S(8)
        local cy = gy + row * cellH + S(8) - M.gridScroll
        if cy + cellH > gy and cy < gy + gh then
            drawPlayerCard(p, cx, cy, cellW - S(16))
        end
    end
    render.SetScissorRect(0, 0, 0, 0, false)
    region(gx, gy, gw, gh, { wheel = function(d) M.gridScroll = M.gridScroll - d * cellH * 0.5 end, passthrough = true })
end

-- =============================================
-- Player window (txAdmin's player modal)
-- =============================================
local MODAL_TABS = {
    { key = "player_modal.tabs.actions", icon = "flash_on" },
    { key = "player_modal.tabs.info", icon = "person" },
    { key = "player_modal.tabs.ids", icon = "format_list_bulleted" },
    { key = "player_modal.tabs.history", icon = "menu_book" },
    { key = "player_modal.tabs.ban", icon = "block", perm = "players.ban", danger = true },
}

local function minsToDuration(mins)
    mins = math.floor(tonumber(mins) or 0)
    local d = math.floor(mins / 1440)
    local h = math.floor((mins % 1440) / 60)
    local m = mins % 60
    local parts = {}
    if d > 0 then parts[#parts + 1] = d .. (d == 1 and " day" or " days") end
    if h > 0 then parts[#parts + 1] = h .. (h == 1 and " hour" or " hours") end
    if m > 0 or #parts == 0 then parts[#parts + 1] = m .. (m == 1 and " minute" or " minutes") end
    return table.concat(parts, ", ")
end

local function tsDate(ts) return os.date("%x", math.floor(tonumber(ts) or 0)) end
local function tsDateTime(ts) return os.date("%x %X", math.floor(tonumber(ts) or 0)) end

local function sectionTitle(text, x, y)
    local font = F(20, 500)
    GA.Text(text, font, x, y, TH.text)
    return select(2, GA.TextSize(text, font))
end

local function drawActionsTab(m, x, y, w)
    local id = m.id
    local cy = y + sectionTitle(T("player_modal.actions.title"), x, y) + S(8)
    local fSec = F(16)
    local function section(title, buttons)
        GA.Text(title, fSec, x, cy, TH.text)
        cy = cy + select(2, GA.TextSize(title, fSec)) + S(5)
        local bx = x
        local bh = S(36)
        for _, b in ipairs(buttons) do
            local bw = outlinedButton(b[1], bx, cy, { enabled = can(b[2]), onClick = b[3] })
            bx = bx + bw + S(10)
        end
        cy = cy + bh + S(15)
    end
    local function reasonDialog(prefix, actionName, needsKey)
        return function()
            GA.OpenDialog({
                title = T("player_modal.actions.moderation." .. prefix .. "_dialog.title") .. " " .. m.name,
                description = T("player_modal.actions.moderation." .. prefix .. "_dialog.description"),
                placeholder = T("player_modal.actions.moderation." .. prefix .. "_dialog.placeholder"),
                onSubmit = function(text)
                    local args = { target = id }
                    args[needsKey] = text
                    run(actionName, args, T("player_modal.actions.moderation." .. prefix .. "_dialog.success"), function(ok)
                        if ok and actionName == "warn" then refreshModal() end
                    end)
                end,
            })
        end
    end
    section(T("player_modal.actions.moderation.title"), {
        { T("player_modal.actions.moderation.options.dm"), "players.direct_message", reasonDialog("dm", "dm", "message") },
        { T("player_modal.actions.moderation.options.warn"), "players.warn", reasonDialog("warn", "warn", "reason") },
        { T("player_modal.actions.moderation.options.kick"), "players.kick", reasonDialog("kick", "kick", "reason") },
        { T("player_modal.actions.moderation.options.set_admin"), "manage.admins", function()
            -- The SteamID64 of the player you clicked: from their Steam identifier, or the player online
            local steamId
            local p = m.details and m.details.player
            for _, id in ipairs(p and p.idsOnline or {}) do
                local sid = tostring(id):match("^steam:(%d+)$")
                if sid then steamId = sid break end
            end
            local ent = Player(m.id)
            if not steamId and IsValid(ent) and not ent:IsBot() then steamId = ent:SteamID64() end
            if not steamId or steamId == "0" or steamId == "" then
                return GA.Notice("This player has no SteamID64 (bots can't be admins).", "error")
            end
            GA.OpenAdminForm({ steamId = steamId, name = (p and p.displayName) or m.name, locked = true })
        end },
    })
    section(T("player_modal.actions.interaction.title"), {
        { T("player_modal.actions.interaction.options.heal"), "players.heal", function()
            run("heal", { target = id }, T("player_modal.actions.interaction.notifications.heal_player"))
        end },
        { T("player_modal.actions.interaction.options.go_to"), "players.teleport", function()
            closeMenu()
            run("goto", { target = id }, T("player_modal.actions.interaction.notifications.tp_player"))
        end },
        { T("player_modal.actions.interaction.options.bring"), "players.teleport", function()
            closeMenu()
            run("bring", { target = id }, T("player_modal.actions.interaction.notifications.bring_player"))
        end },
        { T("player_modal.actions.interaction.options.spectate"), "players.spectate", function()
            if id == LocalPlayer():UserID() then
                return GA.Notice(T("player_modal.actions.interaction.notifications.spectate_yourself"), "error")
            end
            closeMenu()
            run("spectate", { target = id })
        end },
        { T("player_modal.actions.interaction.options.toggle_freeze"), "players.freeze", function()
            if id == LocalPlayer():UserID() then
                return GA.Notice(T("player_modal.actions.interaction.notifications.freeze_yourself"), "error")
            end
            run("freeze", { target = id })
        end },
    })
    section(T("player_modal.actions.troll.title"), {
        { T("player_modal.actions.troll.options.drunk"), "players.troll", function() run("drunk", { target = id }, T("player_modal.actions.command_sent")) end },
        { T("player_modal.actions.troll.options.fire"), "players.troll", function() run("ignite", { target = id }, T("player_modal.actions.command_sent")) end },
        { T("player_modal.actions.troll.options.wild_attack"), "players.troll", function() run("wildAttack", { target = id }, T("player_modal.actions.command_sent")) end },
    })
end

local function infoLine(label, value, x, y, valueCol)
    local font = F(16)
    local head = label .. ": "
    GA.Text(head, font, x, y, TH.text)
    local hw = GA.TextSize(head, font)
    GA.Text(value, font, x + hw, y, valueCol or TH.textSecondary)
    return hw + GA.TextSize(value, font), select(2, GA.TextSize("Ag", font))
end

local function drawInfoTab(m, x, y, w, h)
    local p = m.details.player
    local cy = y + sectionTitle(T("player_modal.info.title"), x, y)
    local lineH = S(24)
    infoLine(T("player_modal.info.session_time"), p.sessionTime and minsToDuration(p.sessionTime) or "--", x, cy)
    cy = cy + lineH
    infoLine(T("player_modal.info.play_time"), p.playTime and minsToDuration(p.playTime) or "--", x, cy)
    cy = cy + lineH
    infoLine(T("player_modal.info.joined"), p.tsJoined and tsDate(p.tsJoined) or "--", x, cy)
    cy = cy + lineH
    local wlW = infoLine(T("player_modal.info.whitelisted_label"), p.tsWhitelisted and tsDate(p.tsWhitelisted) or T("player_modal.info.whitelisted_notyet"), x, cy)
    outlinedButton(p.tsWhitelisted and T("player_modal.info.btn_wl_remove") or T("player_modal.info.btn_wl_add"), x + wlW + S(6), cy + S(1), {
        small = true, color = p.tsWhitelisted and TH.error or TH.success,
        enabled = can("players.whitelist") and p.license ~= nil,
        onClick = function()
            run("whitelist", { target = m.id, status = not p.tsWhitelisted }, T("player_modal.info.btn_wl_success"), function(ok) if ok then refreshModal() end end)
        end,
    })
    cy = cy + lineH
    -- Log: bans and warns
    local bans, warns = 0, 0
    for _, a in ipairs(p.actionHistory or {}) do
        if a.type == "ban" then bans = bans + 1 elseif a.type == "warn" then warns = warns + 1 end
    end
    local font = F(16)
    local head = T("player_modal.info.log_label") .. ": "
    GA.Text(head, font, x, cy, TH.text)
    local lx = x + GA.TextSize(head, font)
    if bans == 0 and warns == 0 then
        local t = T("player_modal.info.log_empty")
        GA.Text(t, font, lx, cy, TH.textSecondary)
        lx = lx + GA.TextSize(t, font)
    else
        local bt = T("player_modal.info.log_ban_count", { smart_count = bans })
        GA.Text(bt, font, lx, cy, TH.error)
        lx = lx + GA.TextSize(bt, font)
        GA.Text(", ", font, lx, cy, TH.textSecondary)
        lx = lx + GA.TextSize(", ", font)
        local wt = T("player_modal.info.log_warn_count", { smart_count = warns })
        GA.Text(wt, font, lx, cy, TH.warning)
        lx = lx + GA.TextSize(wt, font)
    end
    outlinedButton(T("player_modal.info.log_btn"), lx + S(6), cy + S(1), { small = true, color = TH.info, onClick = function() m.tab = 4 end })
    cy = cy + lineH + S(8)
    -- Notes
    local noteH = S(125)
    outlinedField("modal_note", x, cy + S(8), w, noteH, {
        label = T("player_modal.info.notes_placeholder"), multiline = true, value = m.note or "",
        onChange = function(v) m.note = v end,
    })
    cy = cy + S(8) + noteH + S(8)
    outlinedButton("Save Note", x, cy, { onClick = function()
        local note = IsValid(M.entries["modal_note"]) and M.entries["modal_note"]:GetValue() or m.note
        run("saveNote", { target = m.id, note = note }, T("player_modal.info.notes_changed"), function(ok) if ok then refreshModal() end end)
    end })
end

local function idBlock(text, x, y, w, onCopy)
    local h = S(48)
    GA.Box(S(8), x, y, w, h, TH.paper)
    local font = F(16, 400, true)
    GA.Text(GA.Ellipsis(text, font, w - S(30) - S(48)), font, x + S(15), y + h / 2, TH.text, TEXT_ALIGN_LEFT, TEXT_ALIGN_CENTER)
    local bx = x + w - S(48)
    if hovered(bx, y, S(48), h) then GA.Box(S(24), bx, y, S(48), S(48), Color(255, 255, 255, 20)) end
    GA.Icon("file_copy", bx + S(12), y + S(12), S(24), TH.text)
    region(bx, y, S(48), h, { click = onCopy })
    return h + S(7)
end

local function drawIdsTab(m, x, y, w, h)
    local p = m.details.player
    local cy = y
    local function copy(text)
        return function()
            SetClipboardText(text)
            GA.Notice(T("common.copied"))
        end
    end
    local function list(titleKey, ids, emptyText)
        cy = cy + sectionTitle(T(titleKey) .. ":", x, cy) + S(8)
        if not ids or #ids == 0 then
            GA.Text(emptyText, F(16), x, cy, TH.textSecondary)
            cy = cy + S(24) + S(16)
            return
        end
        for _, id in ipairs(ids) do
            cy = cy + idBlock(id, x, cy, w, copy(id))
        end
        cy = cy + S(16)
    end
    render.SetScissorRect(x, y, x + w, y + h, true)
    list("player_modal.ids.current_ids", p.idsOnline, "No identifiers online.")
    list("player_modal.ids.previous_ids", p.idsOffline, "No previous identifiers saved.")
    render.SetScissorRect(0, 0, 0, 0, false)
end

local function drawHistoryTab(m, x, y, w, h)
    local p = m.details.player
    local cy = y + sectionTitle(T("player_modal.history.title") .. ":", x, y) + S(5)
    local history = {}
    for i = #(p.actionHistory or {}), 1, -1 do history[#history + 1] = p.actionHistory[i] end
    if #history == 0 then
        GA.Text("No history found for this player.", F(16), x, cy, TH.textSecondary)
        return
    end
    local serverTime = m.details.serverTime or os.time()
    render.SetScissorRect(x, cy, x + w, y + h, true)
    local fBold, fSmall, fMono, fBody = F(16, 700), F(13), F(12, 700, true), F(16)
    m.historyScroll = m.historyScroll or 0
    local yy = cy - m.historyScroll
    local startY = yy
    for _, a in ipairs(history) do
        local col, msg, foot
        if a.type == "ban" then
            col, msg = Color(194, 41, 62), T("player_modal.history.banned_by", { author = a.author })
        else
            col, msg = Color(241, 196, 15), T("player_modal.history.warned_by", { author = a.author })
        end
        if a.revokedBy then
            col = Color(128, 128, 128)
            foot = T("player_modal.history.revoked_by", { author = a.revokedBy })
        end
        if isnumber(a.exp) then
            foot = T(a.exp < serverTime and "player_modal.history.expired_at" or "player_modal.history.expires_at", { date = tsDateTime(a.exp) })
        end
        local reasonLines = GA.Wrap(a.reason or "", fBody, w - S(20))
        local _, lh = GA.TextSize("Ag", fBody)
        local cardH = S(6) + S(24) + #reasonLines * lh + (foot and S(20) or 0) + S(6)
        GA.Box(0, x, yy, w, cardH, TH.paper)
        surface.SetDrawColor(col)
        surface.DrawRect(x, yy, S(4), cardH)
        GA.Text(msg, fBold, x + S(13), yy + S(6), TH.text)
        local canRevoke = not a.revokedBy and can(a.type == "ban" and "players.ban" or "players.warn")
        local revokeText = T("player_modal.history.btn_revoke")
        local revokeW = math.max(GA.TextSize(string.upper(revokeText), F(11, 500)) + S(12), S(40))
        outlinedButton(revokeText, x + w - S(9) - revokeW, yy + S(6), {
            small = true, color = TH.text, enabled = canRevoke, bg = TH.paper,
            onClick = function() run("revoke", { actionId = a.id }, T("player_modal.history.revoked_success"), function(ok) if ok then refreshModal() end end) end,
        })
        GA.Text(("(%s)  %s"):format(a.id, tsDateTime(a.ts)), fMono, x + w - S(9) - revokeW - S(8), yy + S(9), TH.textSecondary, TEXT_ALIGN_RIGHT)
        local ry = yy + S(6) + S(24)
        for _, l in ipairs(reasonLines) do
            GA.Text(l, fBody, x + S(13), ry, TH.textSecondary)
            ry = ry + lh
        end
        if foot then GA.Text(foot, fSmall, x + S(13), ry + S(4), TH.text) end
        yy = yy + cardH + S(6)
    end
    render.SetScissorRect(0, 0, 0, 0, false)
    local contentH = yy + m.historyScroll - startY
    region(x, cy, w, y + h - cy, { wheel = function(d)
        m.historyScroll = math.Clamp(m.historyScroll - d * S(60), 0, math.max(contentH - (y + h - cy), 0))
    end, passthrough = true })
end

local BAN_DURATIONS = {
    { value = "2 hours", label = function() return "2 " .. T("player_modal.ban.hours") end },
    { value = "8 hours", label = function() return "8 " .. T("player_modal.ban.hours") end },
    { value = "1 day", label = function() return "1 " .. T("player_modal.ban.days"):gsub("s$", "") end },
    { value = "2 days", label = function() return "2 " .. T("player_modal.ban.days") end },
    { value = "1 week", label = function() return "1 " .. T("player_modal.ban.weeks"):gsub("s$", "") end },
    { value = "2 weeks", label = function() return "2 " .. T("player_modal.ban.weeks") end },
    { value = "permanent", label = function() return T("player_modal.ban.permanent") end },
    { value = "custom", label = function() return T("player_modal.ban.custom") end },
}
local BAN_UNITS = { "hours", "days", "weeks", "months" }

local function durationString(d)
    if d == "permanent" then return "permanent" end
    if istable(d) and d.value and d.unit then return d.value .. " " .. d.unit end
    return tostring(d)
end

local function drawBanTab(m, x, y, w)
    m.ban = m.ban or { duration = nil, unit = 2, custom = "" }
    local b = m.ban
    local cy = y + sectionTitle(T("player_modal.ban.title"), x, y) + S(16)
    local fieldH = S(40)
    outlinedField("modal_ban_reason", x, cy, w, fieldH, {
        label = T("player_modal.ban.reason_placeholder"),
        onChange = function(v) b.reason = v end,
    })
    -- Ban templates show under the reason while typing in it
    local templates = m.details.banTemplates or {}
    local reasonEntry = M.entries["modal_ban_reason"]
    local showTemplates = IsValid(reasonEntry) and reasonEntry:HasFocus() and #templates > 0
    cy = cy + fieldH + S(16)
    local durLabel = "--"
    for _, d in ipairs(BAN_DURATIONS) do if d.value == b.duration then durLabel = d.label() end end
    local durY = cy
    outlinedField("modal_ban_duration", x, cy, w, fieldH, {
        label = T("player_modal.ban.duration_placeholder"), readonly = true, display = b.duration and durLabel or "",
        onClick = function()
            local items, sel = {}, 0
            for i, d in ipairs(BAN_DURATIONS) do
                items[i] = d.label()
                if d.value == b.duration then sel = i end
            end
            openPopup(x, durY + fieldH, w, items, sel, function(i) b.duration = BAN_DURATIONS[i].value end)
        end,
    })
    cy = cy + fieldH + S(3)
    GA.Text(T("player_modal.ban.helper_text"), F(12), x + S(14), cy, TH.textSecondary)
    cy = cy + S(20)
    if b.duration == "custom" then
        cy = cy + S(4)
        outlinedField("modal_ban_custom", x, cy, S(100), fieldH, { numeric = true, value = b.custom, onChange = function(v) b.custom = v end })
        local unitX, unitY = x + S(108), cy
        outlinedField("modal_ban_unit", unitX, cy, w - S(108), fieldH, {
            readonly = true, display = T("player_modal.ban." .. BAN_UNITS[b.unit]),
            onClick = function()
                local items = {}
                for i, u in ipairs(BAN_UNITS) do items[i] = T("player_modal.ban." .. u) end
                openPopup(unitX, unitY + fieldH, w - S(108), items, b.unit, function(i) b.unit = i end)
            end,
        })
        cy = cy + fieldH
    end
    cy = cy + S(16)
    containedButton(T("player_modal.ban.submit"), x, cy, TH.error, function()
        local reason = IsValid(M.entries["modal_ban_reason"]) and string.Trim(M.entries["modal_ban_reason"]:GetValue()) or ""
        if reason == "" then return GA.Notice(T("player_modal.ban.reason_required"), "error") end
        if not b.duration then return GA.Notice(T("player_modal.ban.helper_text"), "error") end
        local duration = b.duration
        if duration == "custom" then
            local n = tonumber(b.custom)
            if not n or n <= 0 then return GA.Notice(T("player_modal.ban.helper_text"), "error") end
            duration = n .. " " .. BAN_UNITS[b.unit]
        end
        run("ban", { target = m.id, reason = reason, duration = duration }, T("player_modal.ban.success"), function(ok)
            if ok then closeModal() end
        end)
    end)

    -- Template list (drawn last so it's on top)
    if showTemplates then
        local items = {}
        local typed = string.lower(reasonEntry:GetValue())
        for _, t in ipairs(templates) do
            if typed == "" or string.find(string.lower(t.reason), typed, 1, true) then items[#items + 1] = t end
        end
        local ty = y + select(2, GA.TextSize("Ag", F(20, 500))) + S(16) + fieldH
        local itemH = S(36)
        if #items > 0 then
            GA.Box(S(4), x, ty, w, #items * itemH + S(16), Color(48, 52, 55))
            for i, t in ipairs(items) do
                local iy = ty + S(8) + (i - 1) * itemH
                if hovered(x, iy, w, itemH) then surface.SetDrawColor(255, 255, 255, 20) surface.DrawRect(x, iy, w, itemH) end
                local dur = durationString(t.duration)
                local short = dur == "permanent" and "perm" or dur:gsub("(%d+) (%a)%a*", "%1%2")
                GA.Text(short, F(16, 400, true), x + S(16), iy + itemH / 2, withAlpha(TH.text, 0.75), TEXT_ALIGN_LEFT, TEXT_ALIGN_CENTER)
                GA.Text(GA.Ellipsis(t.reason, F(16), w - S(90)), F(16), x + S(70), iy + itemH / 2, TH.text, TEXT_ALIGN_LEFT, TEXT_ALIGN_CENTER)
                region(x, iy, w, itemH, { click = function()
                    reasonEntry:SetValue(t.reason)
                    b.reason = t.reason
                    local d = durationString(t.duration)
                    local known = false
                    for _, bd in ipairs(BAN_DURATIONS) do if bd.value == d then known = true end end
                    if known then
                        b.duration = d
                    elseif istable(t.duration) then
                        b.duration = "custom"
                        b.custom = tostring(t.duration.value)
                        for ui, u in ipairs(BAN_UNITS) do if u == t.duration.unit then b.unit = ui end end
                        dropEntry("modal_ban_custom")
                    end
                    M.panel:RequestFocus()
                end })
            end
        end
    end
end

local function drawModal()
    local m = M.modal
    local sw, sh = ScrW(), ScrH()
    surface.SetDrawColor(TH.backdrop)
    surface.DrawRect(0, 0, sw, sh)
    region(0, 0, sw, sh, { click = closeModal })
    local w = math.min(S(900), sw - S(64))
    local h = math.Clamp(sh - S(64), S(455), S(650))
    local x, y = (sw - w) / 2, (sh - h) / 2
    GA.Box(S(15), x, y, w, h, TH.bg)
    region(x, y, w, h, { block = true })

    -- Title "[id] name", close button
    local fTitle = F(20, 500)
    local name = m.details and m.details.player and m.details.player.displayName or m.name
    GA.Text(GA.Ellipsis(("[%d] %s"):format(m.id, name), fTitle, w - S(24) - S(80)), fTitle, x + S(24), y + S(16), TH.text)
    local titleH = S(16) + select(2, GA.TextSize("Ag", fTitle)) + S(16)
    surface.SetDrawColor(TH.divider)
    surface.DrawRect(x, y + titleH, w, 1)
    local cbx, cby = x + w - S(16) - S(48), y + S(8)
    if hovered(cbx, cby, S(48), S(48)) then GA.Box(S(24), cbx, cby, S(48), S(48), Color(255, 255, 255, 20)) end
    GA.Icon("close", cbx + S(12), cby + S(12), S(24), TH.text)
    region(cbx, cby, S(48), S(48), { click = function() sndEnter() closeModal() end })

    local bodyY = y + titleH + 1 + S(16)
    local bodyH = y + h - S(16) - bodyY
    if m.error then
        local lines = GA.Wrap(m.error, F(24, 500), w * 0.7)
        for i, l in ipairs(lines) do GA.Text(l, F(24, 500), x + w / 2, bodyY + S(32) + (i - 1) * S(32), TH.text, TEXT_ALIGN_CENTER) end
        return
    end

    -- Tab list on the left
    local lx = x + S(16)
    local lw = S(200)
    local ty = bodyY + S(8)
    for i, tab in ipairs(MODAL_TABS) do
        local enabled = not tab.perm or can(tab.perm)
        local th = S(48)
        local active = m.tab == i
        local hov = enabled and hovered(lx, ty, lw, th)
        if tab.danger and (active or hov) then
            GA.Box(S(8), lx, ty, lw, th, active and hov and Color(194, 13, 37, 204) or TH.error)
        elseif active then
            GA.Box(S(8), lx, ty, lw, th, hov and Color(70, 74, 78) or Color(57, 62, 66))
        elseif hov then
            GA.Box(S(8), lx, ty, lw, th, Color(255, 255, 255, 20))
        end
        local a = enabled and 1 or 0.38
        GA.Icon(tab.icon, lx + S(16), ty + (th - S(24)) / 2, S(24), withAlpha(TH.text, a))
        GA.Text(T(tab.key), F(16), lx + S(16) + S(56), ty + th / 2, withAlpha(TH.text, a), TEXT_ALIGN_LEFT, TEXT_ALIGN_CENTER)
        if enabled then
            region(lx, ty, lw, th, { click = function()
                if m.tab ~= i then sndMove() m.tab = i M.popup = nil end
            end })
        end
        ty = ty + th
    end
    surface.SetDrawColor(TH.divider)
    surface.DrawRect(lx + lw + S(16), bodyY, 1, bodyH)

    -- Tab content
    local cx = lx + lw + S(16) + 1 + S(24)
    local cw = x + w - S(16) - S(24) - cx
    local cy = bodyY + S(20)
    local ch = bodyY + bodyH - cy
    if m.loading then
        GA.Spinner(cx + cw / 2, bodyY + bodyH / 2, S(20), TH.primary)
        return
    end
    if m.tab == 1 then drawActionsTab(m, cx, cy, cw)
    elseif m.tab == 2 then drawInfoTab(m, cx, cy, cw, ch)
    elseif m.tab == 3 then drawIdsTab(m, cx, cy - S(12), cw, ch + S(12))
    elseif m.tab == 4 then drawHistoryTab(m, cx - S(8), cy - S(4), cw + S(16), ch + S(4))
    elseif m.tab == 5 then drawBanTab(m, cx, cy, cw) end
end

-- =============================================
-- Input dialog and dropdown popup drawing
-- =============================================
local function drawDialog()
    local d = M.dialog
    local sw, sh = ScrW(), ScrH()
    surface.SetDrawColor(TH.backdrop)
    surface.DrawRect(0, 0, sw, sh)
    region(0, 0, sw, sh, { click = closeDialog })
    local w = math.min(S(600), sw - S(64))
    local pad = S(24)
    local fTitle, fDesc = F(20, 500), F(16)
    local descLines = GA.Wrap(d.description or "", fDesc, w - pad * 2)
    local _, titleLH = GA.TextSize("Ag", fTitle)
    local _, descLH = GA.TextSize("Ag", fDesc)
    local h = S(16) + titleLH + S(16) + #descLines * descLH + S(8) + S(32) + S(20) + S(8) + S(36) + S(8)
    local x, y = (sw - w) / 2, (sh - h) / 2
    GA.Box(S(4), x, y, w, h, TH.bg)
    region(x, y, w, h, { block = true })
    GA.Text(d.title, fTitle, x + pad, y + S(16), TH.primary)
    local cy = y + S(16) + titleLH + S(16)
    for _, l in ipairs(descLines) do
        GA.Text(l, fDesc, x + pad, cy, TH.textSecondary)
        cy = cy + descLH
    end
    cy = cy + S(8)
    -- Input with the pencil icon
    GA.Icon("create", x + pad, cy + S(4), S(24), TH.textSecondary)
    local ex = x + pad + S(32)
    local e = textEntry("dialog_input", ex, cy, w - pad * 2 - S(32), S(32), {
        font = fDesc, focus = true, multiline = d.isMultiline, onEnter = submitDialog,
    })
    if e:GetValue() == "" and d.placeholder then
        GA.Text(d.placeholder, fDesc, ex + S(3), cy + S(5), withAlpha(TH.text, 0.42))
    end
    surface.SetDrawColor(e:HasFocus() and TH.primary or TH.inputLine)
    surface.DrawRect(x + pad, cy + S(32), w - pad * 2, e:HasFocus() and S(2) or 1)
    cy = cy + S(32) + S(20) + S(8)
    -- Actions
    local bx = x + S(8)
    for _, sug in ipairs(d.suggestions or {}) do
        local bw = textButton(sug, bx, cy, TH.textSecondary, function() submitDialog(sug) end)
        bx = bx + bw + S(8)
    end
    local rx = x + w - S(8)
    local sw2 = textButton(T("common.submit"), rx, cy, TH.primary, function() submitDialog(e:GetValue()) end, true)
    textButton(T("common.cancel"), rx - sw2 - S(8), cy, TH.textSecondary, closeDialog, true)
end


-- =============================================
-- Add Admin form (from a player's window, or typing a SteamID64), like the panel's
-- =============================================
--- Turns a Steam name into a valid account name (3-20 letters, numbers, . - _)
local function accountNameFrom(steamName)
    local n = tostring(steamName or ""):gsub("[^%w_%.%-]", "")
    n = n:gsub("[%.%-][%.%-]+", "-"):gsub("^[%.%-]+", ""):gsub("[%.%-]+$", "")
    n = n:sub(1, 20):gsub("[%.%-]+$", "")
    if #n < 3 then n = (n .. "admin"):sub(1, 20) end
    return n
end

function GA.OpenAdminForm(opts)
    dropEntriesWith("admin_")
    M.popup = nil
    local name = opts.name and accountNameFrom(opts.name) or ""
    M.adminForm = {
        steamId = opts.steamId or "",
        name = name,
        autoName = name ~= "",
        locked = opts.locked == true,
        perms = {},
        scroll = 0,
    }
end

local function closeAdminForm()
    M.adminForm = nil
    dropEntriesWith("admin_")
end

-- The permissions the panel shows in red
local DANGEROUS = { all_permissions = true, ["manage.admins"] = true, ["console.write"] = true, ["settings.write"] = true, ["server.files.write"] = true }

local function checkbox(label, x, y, w, checked, danger, onToggle)
    local h = S(32)
    local font = F(14)
    if hovered(x, y, w, h) then GA.Box(S(16), x - S(4), y, S(32) + S(4), h, Color(255, 255, 255, 20)) end
    GA.Icon(checked and "check_box" or "check_box_outline_blank", x, y + (h - S(24)) / 2, S(24), checked and TH.primary or TH.textSecondary)
    GA.Text(GA.Ellipsis(label, font, w - S(32)), font, x + S(32), y + h / 2, danger and TH.error or TH.text, TEXT_ALIGN_LEFT, TEXT_ALIGN_CENTER)
    region(x, y, w, h, { click = function() sndMove() onToggle() end })
    return h
end

local function submitAdminForm()
    local f = M.adminForm
    if not f or f.busy then return end
    local steamId = f.locked and f.steamId or (IsValid(M.entries["admin_steamid"]) and string.Trim(M.entries["admin_steamid"]:GetValue()) or "")
    local name = IsValid(M.entries["admin_name"]) and string.Trim(M.entries["admin_name"]:GetValue()) or f.name
    if steamId == "" then return GA.Notice("Enter a SteamID64.", "error") end
    if name == "" then return GA.Notice("Enter an account name.", "error") end
    local perms = {}
    for _, p in ipairs(GA.AdminPermissions or {}) do
        if f.perms[p.key] then perms[#perms + 1] = p.key end
    end
    f.busy = true
    GA.MenuRequest("addAdmin", { steamId = steamId, name = name, permissions = perms, autoName = f.autoName and name == f.name }, function(ok, data)
        if M.adminForm ~= f then return end
        f.busy = false
        if ok then
            f.result = { name = data.name or name, password = data.password or "" }
            dropEntriesWith("admin_")
        else
            GA.Notice(data.error or T("misc.unknown_error"), "error")
        end
    end)
end

local function drawAdminForm()
    local f = M.adminForm
    local sw, sh = ScrW(), ScrH()
    surface.SetDrawColor(TH.backdrop)
    surface.DrawRect(0, 0, sw, sh)
    region(0, 0, sw, sh, { click = function() if not f.busy then closeAdminForm() end end })
    local w = math.min(S(900), sw - S(64))
    local pad = S(24)
    local fTitle, fBody = F(20, 500), F(16)
    local _, titleLH = GA.TextSize("Ag", fTitle)
    local _, bodyLH = GA.TextSize("Ag", fBody)

    -- Done: show the backup password once
    if f.result then
        local h = S(16) + titleLH + S(16) + bodyLH * 2 + S(16) + S(48) + S(16) + S(36) + S(16)
        local x, y = (sw - w) / 2, (sh - h) / 2
        GA.Box(S(4), x, y, w, h, TH.bg)
        region(x, y, w, h, { block = true })
        GA.Text("Admin added", fTitle, x + pad, y + S(16), TH.primary)
        local cy = y + S(16) + titleLH + S(16)
        GA.Text(f.result.name .. " can now log in to the panel with Steam, and gets the in-game menu right away.", fBody, x + pad, cy, TH.textSecondary)
        cy = cy + bodyLH
        GA.Text("Their backup password, shown only this once:", fBody, x + pad, cy, TH.textSecondary)
        cy = cy + bodyLH + S(16)
        local bw = w - pad * 2
        GA.Box(S(8), x + pad, cy, bw, S(48), TH.paper)
        GA.Text(f.result.password, F(18, 600, true), x + pad + S(15), cy + S(24), TH.text, TEXT_ALIGN_LEFT, TEXT_ALIGN_CENTER)
        local cbx = x + pad + bw - S(48)
        if hovered(cbx, cy, S(48), S(48)) then GA.Box(S(24), cbx, cy, S(48), S(48), Color(255, 255, 255, 20)) end
        GA.Icon("file_copy", cbx + S(12), cy + S(12), S(24), TH.text)
        region(cbx, cy, S(48), S(48), { click = function() SetClipboardText(f.result.password) GA.Notice(T("common.copied")) end })
        cy = cy + S(48) + S(16)
        textButton("Done", x + w - S(8), cy, TH.primary, closeAdminForm, true)
        return
    end

    -- Form. Permissions like the panel's form: panel permissions on the left, player
    -- permissions on the right, the dangerous ones in red
    local perms = GA.AdminPermissions or {}
    local left, right = {}, {}
    for _, p in ipairs(perms) do
        local isPlayer = p.key:sub(1, 8) == "players." or p.key:sub(1, 5) == "menu."
        if isPlayer then right[#right + 1] = p else left[#left + 1] = p end
    end
    local twoCols = w >= S(600)
    local cells = {} -- { perm, col, row }
    if twoCols then
        for i, p in ipairs(left) do cells[#cells + 1] = { p, 0, i - 1 } end
        for i, p in ipairs(right) do cells[#cells + 1] = { p, 1, i - 1 } end
    else
        for i, p in ipairs(left) do cells[#cells + 1] = { p, 0, i - 1 } end
        for i, p in ipairs(right) do cells[#cells + 1] = { p, 0, #left + i - 1 } end
    end
    local rows = twoCols and math.max(#left, #right) or (#left + #right)
    local rowH = S(32)
    local fieldH = S(40)
    local stackFields = w < S(560)
    local fieldsH = stackFields and (fieldH * 2 + S(16)) or fieldH
    local fixedH = S(16) + titleLH + S(12) + bodyLH + S(20) + fieldsH + S(20) + bodyLH + S(8)
    local bottomH = S(8) + S(36) + S(8)
    local gridH = math.max(math.min(rows * rowH, sh - S(64) - fixedH - bottomH), rowH * 3)
    local h = fixedH + gridH + bottomH
    local x, y = (sw - w) / 2, (sh - h) / 2
    GA.Box(S(4), x, y, w, h, TH.bg)
    region(x, y, w, h, { block = true })

    GA.Text(f.locked and ("Give Admin to " .. f.name) or "Add Admin", fTitle, x + pad, y + S(16), TH.primary)
    local cy = y + S(16) + titleLH + S(12)
    GA.Text(GA.Ellipsis("They log in to the panel with Steam, and get the in-game menu right away.", fBody, w - pad * 2), fBody, x + pad, cy, TH.textSecondary)
    cy = cy + bodyLH + S(20)

    -- SteamID64 and account name
    local fw = stackFields and (w - pad * 2) or ((w - pad * 2 - S(16)) / 2)
    outlinedField("admin_steamid", x + pad, cy, fw, fieldH, {
        label = "SteamID64", value = f.steamId, readonly = f.locked, display = f.steamId, noArrow = true,
        onEnter = submitAdminForm,
        -- Typed the SteamID64 of someone who is online: fill in their name (unless you typed one)
        onChange = function(val)
            local entry = M.entries["admin_name"]
            if not IsValid(entry) or (entry:GetValue() ~= "" and entry:GetValue() ~= f.name) then return end
            val = string.Trim(val)
            for _, pl in ipairs(player.GetAll()) do
                if not pl:IsBot() and pl:SteamID64() == val then
                    f.name = accountNameFrom(pl:Nick())
                    f.autoName = true
                    entry:SetValue(f.name)
                    return
                end
            end
        end,
    })
    local nx, ny = stackFields and (x + pad) or (x + pad + fw + S(16)), stackFields and (cy + fieldH + S(16)) or cy
    outlinedField("admin_name", nx, ny, fw, fieldH, {
        label = "Account name", value = f.name, onEnter = submitAdminForm,
    })
    cy = cy + fieldsH + S(20)

    -- Permissions
    GA.Text("Permissions", F(16, 500), x + w / 2, cy, TH.text, TEXT_ALIGN_CENTER)
    cy = cy + bodyLH + S(8)
    local colW = twoCols and (w - pad * 2) / 2 or (w - pad * 2)
    f.scroll = math.Clamp(f.scroll, 0, math.max(rows * rowH - gridH, 0))
    render.SetScissorRect(x, cy, x + w, cy + gridH, true)
    for _, c in ipairs(cells) do
        local p, col, row = c[1], c[2], c[3]
        local px, py = x + pad + col * colW, cy + row * rowH - f.scroll
        if py + rowH > cy and py < cy + gridH then
            checkbox(p.label, px, py, colW - S(8), f.perms[p.key] == true, DANGEROUS[p.key], function()
                f.perms[p.key] = not f.perms[p.key] or nil
            end)
        end
    end
    render.SetScissorRect(0, 0, 0, 0, false)
    region(x, cy, w, gridH, { wheel = function(d) f.scroll = f.scroll - d * rowH end, passthrough = true })
    cy = cy + gridH + S(8)

    -- Actions
    if f.busy then
        GA.Spinner(x + w - S(40), cy + S(18), S(12), TH.primary)
        return
    end
    local bw = textButton(f.locked and "Give Admin" or "Add Admin", x + w - S(8), cy, TH.primary, submitAdminForm, true)
    textButton(T("common.cancel"), x + w - S(8) - bw - S(8), cy, TH.textSecondary, closeAdminForm, true)
end

local function drawPopup()
    local p = M.popup
    local itemH = S(36)
    local h = #p.items * itemH + S(16)
    local y = math.min(p.y, ScrH() - h - S(8))
    region(0, 0, ScrW(), ScrH(), { click = function() M.popup = nil end })
    GA.Box(S(4), p.x, y, p.w, h, Color(48, 52, 55))
    for i, text in ipairs(p.items) do
        local iy = y + S(8) + (i - 1) * itemH
        if i == p.selected then
            surface.SetDrawColor(TH.primary.r, TH.primary.g, TH.primary.b, 41)
            surface.DrawRect(p.x, iy, p.w, itemH)
        end
        if hovered(p.x, iy, p.w, itemH) then
            surface.SetDrawColor(255, 255, 255, 20)
            surface.DrawRect(p.x, iy, p.w, itemH)
        end
        GA.Text(GA.Ellipsis(text, F(16), p.w - S(32)), F(16), p.x + S(16), iy + itemH / 2, TH.text, TEXT_ALIGN_LEFT, TEXT_ALIGN_CENTER)
        region(p.x, iy, p.w, itemH, { click = function()
            sndMove()
            local cb = p.onPick
            M.popup = nil
            cb(i)
        end })
    end
end

-- =============================================
-- The panel: one full screen panel that draws everything
-- =============================================
local function paint(self, w, h)
    M.frame = M.frame + 1
    M.regions = {}
    topLayer = M.popup and LAYER_POPUP or ((M.dialog or M.adminForm) and LAYER_DIALOG) or (M.modal and LAYER_MODAL) or LAYER_PAGE
    surface.SetAlphaMultiplier(M.alpha)

    drawLayer = LAYER_PAGE
    if not M.modalOnly then
        local mx, my, mw, mh = drawMenuBox()
        if M.page == 1 then
            local item = mainItems[M.sel]
            if item then drawTooltip(mx + mw / 2, my + mh, itemLabel(item)) end
        else
            drawPlayersPage(my + mh)
        end
    end
    if M.modal then
        drawLayer = LAYER_MODAL
        drawModal()
    end
    if M.adminForm then
        drawLayer = LAYER_DIALOG
        drawAdminForm()
    end
    if M.dialog then
        drawLayer = LAYER_DIALOG
        drawDialog()
    end
    if M.popup then
        drawLayer = LAYER_POPUP
        drawPopup()
    end
    drawLayer = LAYER_PAGE

    surface.SetAlphaMultiplier(1)
    -- Hide text boxes that weren't drawn this frame
    for id, e in pairs(M.entries) do
        if not IsValid(e) then
            M.entries[id] = nil
        elseif e.gmUsed ~= M.frame then
            e:SetVisible(false)
        end
    end
end

local function topRegionAt(mx, my, wantKey)
    for i = #M.regions, 1, -1 do
        local r = M.regions[i]
        if r.layer >= topLayer and mx >= r.x and my >= r.y and mx < r.x + r.w and my < r.y + r.h then
            if r[wantKey] then return r end
            if not r.passthrough then return nil end
        end
    end
end

local function onMousePressed(self, code)
    local mx, my = gui.MousePos()
    self:RequestFocus()
    if code == MOUSE_LEFT then
        local r = topRegionAt(mx, my, "click")
        if r then r.click() end
    elseif code == MOUSE_RIGHT then
        local r = topRegionAt(mx, my, "rclick")
        if r then r.rclick() end
    end
end

local function onMouseWheeled(self, delta)
    local mx, my = gui.MousePos()
    local r = topRegionAt(mx, my, "wheel")
    if r then r.wheel(delta) end
end

local function onKeyCodePressed(self, key)
    if M.popup then
        if key == KEY_ESCAPE or key == KEY_BACKSPACE then M.popup = nil end
        return
    end
    if M.adminForm then
        if key == KEY_ESCAPE or key == KEY_BACKSPACE then closeAdminForm()
        elseif (key == KEY_ENTER or key == KEY_PAD_ENTER) and not M.adminForm.result then submitAdminForm() end
        return
    end
    if M.dialog then
        if key == KEY_ESCAPE or key == KEY_BACKSPACE then closeDialog()
        elseif key == KEY_ENTER or key == KEY_PAD_ENTER then
            local e = M.entries["dialog_input"]
            submitDialog(IsValid(e) and e:GetValue() or "")
        end
        return
    end
    if M.modal then
        if key == KEY_ESCAPE or key == KEY_BACKSPACE then closeModal() end
        return
    end
    if key == KEY_TAB then
        sndMove()
        M.page = M.page == 1 and 2 or 1
        return
    end
    if key == KEY_BACKSPACE or key == KEY_ESCAPE then return M.Close() end
    if M.page ~= 1 then return end
    if key == KEY_UP then
        sndMove()
        M.sel = M.sel <= 1 and #mainItems or M.sel - 1
    elseif key == KEY_DOWN then
        sndMove()
        M.sel = M.sel >= #mainItems and 1 or M.sel + 1
    elseif key == KEY_LEFT then
        cycleOption(mainItems[M.sel], -1)
    elseif key == KEY_RIGHT then
        cycleOption(mainItems[M.sel], 1)
    elseif key == KEY_ENTER or key == KEY_PAD_ENTER then
        activateItem(mainItems[M.sel])
    end
end

local function think(self)
    local target = M.visible and 1 or 0
    M.alpha = math.Approach(M.alpha, target, FrameTime() / 0.15)
    if not M.visible and M.alpha <= 0 then
        self:Remove()
        return
    end
    if self:GetWide() ~= ScrW() or self:GetTall() ~= ScrH() then self:SetSize(ScrW(), ScrH()) end
end

function GA.OpenMenu(targetId)
    if not GA.MyAdmin then return end
    if M.visible and not targetId then return M.Close() end
    if not IsValid(M.panel) then
        local p = vgui.Create("EditablePanel")
        p:SetPos(0, 0)
        p:SetSize(ScrW(), ScrH())
        p:MakePopup()
        p:SetKeyboardInputEnabled(true)
        p:SetMouseInputEnabled(true)
        p.Paint = paint
        p.Think = think
        p.OnMousePressed = onMousePressed
        p.OnMouseWheeled = onMouseWheeled
        p.OnKeyCodePressed = onKeyCodePressed
        p.OnRemove = function()
            M.entries = {}
            M.visible = false
            M.alpha = 0
        end
        M.panel = p
    end
    M.visible = true
    M.modalOnly = false
    if targetId then
        local p = Player(targetId)
        M.modalOnly = true
        openModal({ id = targetId, name = IsValid(p) and p:Nick() or ("#" .. targetId) })
    end
    refreshPlayers()
end

-- Esc closes the dialog, player window or menu instead of opening the game menu
hook.Add("OnPauseMenuShow", "gmAdmin_Menu", function()
    if not M.visible then return end
    if M.popup then M.popup = nil
    elseif M.adminForm then closeAdminForm()
    elseif M.dialog then closeDialog()
    elseif M.modal then closeModal()
    else M.Close() end
    return false
end)

net.Receive(GA.NET.openMenu, function()
    local target = net.ReadInt(16)
    GA.OpenMenu(target > 0 and target or nil)
end)
