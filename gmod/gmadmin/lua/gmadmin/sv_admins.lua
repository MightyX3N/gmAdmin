-- In-game admins: players whose SteamID/Discord matches a gmAdmin admin get the in-game menu.
-- Permissions come from gmAdmin, and punishments go through the panel API so they are saved there.
local GA = GMADMIN

GA.Admins = GA.Admins or {} -- [userid] = { name, perms }
local failedAuths = {}
local AUTH_COOLDOWN = 15

local function sendAdminState(ply, name, perms, reason)
    net.Start(GA.NET.setAdmin)
        net.WriteBool(name ~= false)
        net.WriteString(name or "")
        net.WriteString(util.TableToJSON(perms or {}))
        net.WriteString(reason or "")
        net.WriteBool(GA.Features.menuEnabled ~= false)
    net.Send(ply)
end

local function authFail(ply, reason)
    local userid = ply:UserID()
    GA.Admins[userid] = nil
    failedAuths[userid] = CurTime()
    sendAdminState(ply, false, nil, reason)
    hook.Run("gmAdmin_AdminAuth", ply, false)
end

function GA.AuthPlayer(ply)
    if not IsValid(ply) or ply:IsBot() then return end
    local userid = ply:UserID()
    if failedAuths[userid] and failedAuths[userid] + AUTH_COOLDOWN > CurTime() then
        return authFail(ply, "too many auth attempts")
    end
    GA.AdminApi(ply, "GET", "/auth/self", nil, function(ok, resp)
        if not IsValid(ply) then return end
        if not istable(resp) or resp.logout or not isstring(resp.name) then
            return authFail(ply, istable(resp) and (resp.reason or resp.error) or "invalid response")
        end
        local perms = istable(resp.permissions) and resp.permissions or {}
        GA.Admins[userid] = { name = resp.name, perms = perms }
        GA.Print(("Authenticated admin #%s %s (%s)"):format(userid, resp.name, table.concat(perms, ", ")))
        sendAdminState(ply, resp.name, perms)
        hook.Run("gmAdmin_AdminAuth", ply, true, resp.name, perms)
    end)
end

function GA.IsAdmin(ply)
    return IsValid(ply) and GA.Admins[ply:UserID()] ~= nil
end

function GA.AdminHasPerm(ply, perm)
    local admin = IsValid(ply) and GA.Admins[ply:UserID()]
    return admin and GA.HasPerm(admin.perms, perm) or false
end

hook.Add("PlayerInitialSpawn", "gmAdmin_AdminAuth", function(ply)
    timer.Simple(2, function() GA.AuthPlayer(ply) end)
end)

hook.Add("PlayerDisconnected", "gmAdmin_AdminDrop", function(ply)
    GA.Admins[ply:UserID()] = nil
end)

GA.EventHandlers.adminsUpdated = function()
    GA.Admins = {}
    failedAuths = {}
    for _, ply in ipairs(player.GetHumans()) do
        GA.AuthPlayer(ply)
    end
end

-- Opening the menu: !gmadmin / /gmadmin in chat or the gmadmin console command
local function openMenu(ply)
    if not GA.Features.menuEnabled then
        return GA.Notify(ply, GA.T("nui_menu.misc.not_enabled"), true)
    end
    if not GA.IsAdmin(ply) then
        return GA.Notify(ply, GA.T("nui_menu.misc.menu_not_admin"), true)
    end
    net.Start(GA.NET.openMenu)
    net.Send(ply)
end
concommand.Add("gmadmin", function(ply) if IsValid(ply) then openMenu(ply) end end)
hook.Add("PlayerSay", "gmAdmin_MenuChat", function(ply, text)
    local cmd = string.lower(string.Trim(text))
    if cmd == "!gmadmin" or cmd == "/gmadmin" or cmd == "!tx" or cmd == "/tx" then
        openMenu(ply)
        return ""
    end
end)

function GA.Notify(ply, text, isError)
    net.Start(GA.NET.notify)
        net.WriteString(text)
        net.WriteBool(isError and true or false)
    net.Send(ply)
end


-- =============================================
-- Menu actions
-- =============================================
local function menuLog(ply, message, action)
    GA.Logger(ply:UserID(), "MenuEvent", { action = action, message = message })
end

local function targetPlayer(args)
    return Player(tonumber(args.target) or -1)
end

local frozen = {}
hook.Add("PlayerDisconnected", "gmAdmin_Unfreeze", function(ply) frozen[ply:UserID()] = nil end)

local actions = {}

actions.players = { perm = nil, run = function(ply)
    local list = {}
    for _, p in ipairs(player.GetAll()) do
        list[#list + 1] = {
            id = p:UserID(),
            name = p:Nick(),
            health = p:Health(),
            armor = p:Armor(),
            alive = p:Alive(),
            bot = p:IsBot(),
            admin = GA.Admins[p:UserID()] ~= nil,
            frozen = frozen[p:UserID()] == true,
            steamid = GA.AdminHasPerm(ply, "menu.viewids") and (p:SteamID64() or "") or "",
            ping = p:Ping(),
        }
    end
    return true, { players = list }
end }

actions["goto"] = { perm = "players.teleport", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return false, "Player not found." end
    ply:SetPos(t:GetPos() + t:GetForward() * -60 + Vector(0, 0, 10))
    menuLog(ply, "teleported to " .. t:Nick(), "teleportPlayer")
    return true
end }

actions.bring = { perm = "players.teleport", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return false, "Player not found." end
    t:SetPos(ply:GetPos() + ply:GetForward() * 60 + Vector(0, 0, 10))
    menuLog(ply, "brought " .. t:Nick(), "summonPlayer")
    return true
end }

actions.freeze = { perm = "players.freeze", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return false, "Player not found." end
    local state = not frozen[t:UserID()]
    frozen[t:UserID()] = state or nil
    t:Freeze(state)
    net.Start(GA.NET.frozen) net.WriteBool(state) net.WriteString(GA.T("nui_menu.frozen.was_frozen")) net.Send(t)
    menuLog(ply, (state and "froze " or "unfroze ") .. t:Nick(), "freezePlayer")
    return true, { message = GA.T(state and "nui_menu.frozen.froze_player" or "nui_menu.frozen.unfroze_player") }
end }

actions.heal = { perm = "players.heal", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return false, "Player not found." end
    if not t:Alive() then t:Spawn() end
    t:SetHealth(t:GetMaxHealth())
    menuLog(ply, "healed " .. t:Nick(), "healPlayer")
    return true
end }

actions.healAll = { perm = "players.heal", run = function(ply)
    for _, p in ipairs(player.GetAll()) do
        if p:Alive() then p:SetHealth(p:GetMaxHealth()) end
    end
    menuLog(ply, "healed all players", "healAll")
    return true
end }

actions.slay = { perm = "players.troll", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return false, "Player not found." end
    t:Kill()
    menuLog(ply, "slayed " .. t:Nick(), "slayPlayer")
    return true
end }

actions.noclip = { perm = "players.playermode", run = function(ply)
    local on = ply:GetMoveType() ~= MOVETYPE_NOCLIP
    ply:SetMoveType(on and MOVETYPE_NOCLIP or MOVETYPE_WALK)
    menuLog(ply, on and "enabled noclip" or "disabled noclip", "playerModeChanged")
    return true
end }

actions.god = { perm = "players.playermode", run = function(ply)
    local on = not ply:HasGodMode()
    if on then ply:GodEnable() else ply:GodDisable() end
    menuLog(ply, on and "enabled god mode" or "became mortal (standard mode)", "playerModeChanged")
    return true
end }

actions.spectate = { perm = "players.spectate", run = function(ply, args)
    local t = targetPlayer(args)
    if IsValid(t) and t ~= ply then
        ply:Spectate(OBS_MODE_IN_EYE)
        ply:SpectateEntity(t)
        menuLog(ply, "started spectating " .. t:Nick(), "spectatePlayer")
    else
        ply:UnSpectate()
        ply:Spawn()
    end
    return true
end }

actions.cleanup = { perm = "menu.clear_area", run = function(ply)
    game.CleanUpMap()
    menuLog(ply, "cleaned up the map", "clearArea")
    return true
end }

-- These go through the panel API (saved in the gmAdmin database, same as the web panel)
local function panelPlayerAction(action, bodyKeys)
    return { perm = nil, async = true, run = function(ply, args, done)
        local t = targetPlayer(args)
        if not IsValid(t) then return done(false, "Player not found.") end
        local body = {}
        for _, key in ipairs(bodyKeys) do body[key] = tostring(args[key] or "") end
        local path = ("/player/%s?mutex=%s&netid=%d"):format(action, GA.Runtime.mutex or "", t:UserID())
        GA.AdminApi(ply, "POST", path, body, function(ok, resp)
            if resp.error then return done(false, resp.error) end
            if resp.logout then return done(false, resp.reason or "not authorized") end
            done(true, { message = resp.msg or resp.success and "Done." or nil })
        end)
    end }
end
actions.warn = panelPlayerAction("warn", { "reason" })
actions.kick = panelPlayerAction("kick", { "reason" })
actions.ban = panelPlayerAction("ban", { "reason", "duration" })
actions.dm = panelPlayerAction("message", { "message" })

actions.announce = { perm = "announcement", async = true, run = function(ply, args, done)
    GA.AdminApi(ply, "POST", "/fxserver/commands", { action = "admin_broadcast", parameter = tostring(args.message or "") }, function(ok, resp)
        if resp.type == "error" or resp.error then return done(false, resp.msg or resp.error) end
        done(true, { message = resp.msg })
    end)
end }

--- Plugins/gamemodes can add menu actions: GMADMIN.RegisterMenuAction("name", { perm = "...", run = fn(ply, args) })
function GA.RegisterMenuAction(name, def)
    actions[name] = def
end

net.Receive(GA.NET.menuRequest, function(_, ply)
    local reqId = net.ReadUInt(16)
    local action = net.ReadString()
    local args = util.JSONToTable(net.ReadString()) or {}

    local function respond(ok, data)
        if not IsValid(ply) then return end
        if not ok and isstring(data) then data = { error = data } end
        net.Start(GA.NET.menuResponse)
            net.WriteUInt(reqId, 16)
            net.WriteBool(ok and true or false)
            net.WriteString(util.TableToJSON(istable(data) and data or {}))
        net.Send(ply)
    end

    if not GA.IsAdmin(ply) then return respond(false, GA.T("nui_menu.misc.menu_not_admin")) end
    local def = actions[action]
    if not def then return respond(false, "Unknown action.") end
    if def.perm and not GA.AdminHasPerm(ply, def.perm) then
        return respond(false, GA.T("nui_menu.misc.no_perms"))
    end
    if def.async then
        def.run(ply, args, respond)
    else
        local ok, a, b = pcall(def.run, ply, args)
        if not ok then return respond(false, tostring(a)) end
        respond(a, b)
    end
end)
