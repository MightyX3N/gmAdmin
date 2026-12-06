-- In-game admins: players whose SteamID/Discord matches a gmAdmin admin get the in-game menu.
-- Permissions come from gmAdmin, and punishments go through the panel API so they are saved there.
local GA = GMADMIN

GA.Admins = GA.Admins or {} -- [userid] = { name, perms }
local failedAuths = {}
local AUTH_COOLDOWN = 15

-- What the menu needs (only admins get it): its texts in the panel's language,
-- the permission list for the Add Admin form, and whether the server has a map
local function getMenuData()
    local phrases = {}
    for k, v in pairs(GA.Phrases) do
        if k:sub(1, 9) == "nui_menu." then phrases[k] = v end
    end
    return util.Compress(util.TableToJSON({
        phrases = phrases,
        permissions = GA.Runtime.adminPermissions or {},
        mapEnabled = GA.Map and GA.Map.IsEnabled() or false,
    }))
end

local function sendAdminState(ply, name, perms, reason)
    net.Start(GA.NET.setAdmin)
        net.WriteBool(name ~= false)
        net.WriteString(name or "")
        net.WriteString(util.TableToJSON(perms or {}))
        net.WriteString(reason or "")
        net.WriteBool(GA.Features.menuEnabled ~= false)
        if name ~= false then
            local data = getMenuData()
            net.WriteUInt(#data, 32)
            net.WriteData(data, #data)
        else
            net.WriteUInt(0, 32)
        end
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

-- Opening the menu: !gmadmin / !tx in chat or the gmadmin console command.
-- "!tx 5" or "!tx name" opens that player's window directly, like txAdmin's /tx <id>.
local function findTarget(query)
    query = string.Trim(query or "")
    if query == "" then return nil end
    local byId = Player(tonumber(query) or -1)
    if IsValid(byId) then return byId end
    local lower = string.lower(query)
    for _, p in ipairs(player.GetAll()) do
        if string.find(string.lower(p:Nick()), lower, 1, true) then return p end
    end
    return false
end

local function openMenu(ply, query)
    if not GA.Features.menuEnabled then
        return GA.Notify(ply, GA.T("nui_menu.misc.not_enabled"), true)
    end
    if not GA.IsAdmin(ply) then
        return GA.Notify(ply, GA.T("nui_menu.misc.menu_not_admin"), true)
    end
    local target = findTarget(query)
    if target == false then
        return GA.Notify(ply, GA.T("nui_menu.player_modal.misc.target_not_found", { target = query }), true)
    end
    net.Start(GA.NET.openMenu)
        net.WriteInt(IsValid(target) and target:UserID() or 0, 16)
    net.Send(ply)
end
concommand.Add("gmadmin", function(ply, _, args) if IsValid(ply) then openMenu(ply, table.concat(args, " ")) end end)
hook.Add("PlayerSay", "gmAdmin_MenuChat", function(ply, text)
    local cmd, rest = string.match(string.Trim(text), "^(%S+)%s*(.-)$")
    cmd = string.lower(cmd or "")
    if cmd == "!gmadmin" or cmd == "/gmadmin" or cmd == "!tx" or cmd == "/tx" then
        openMenu(ply, rest)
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

local function notFound() return false, "Player not found." end

local frozen = {}
local lastPos = {}   -- [userid] = position before the admin's last teleport
local modes = {}     -- [userid] = { mode, jump, run, walk } for player modes
hook.Add("PlayerDisconnected", "gmAdmin_MenuCleanup", function(ply)
    local id = ply:UserID()
    frozen[id], lastPos[id], modes[id] = nil, nil, nil
end)

local function teleport(ply, pos)
    lastPos[ply:UserID()] = ply:GetPos()
    if ply:InVehicle() then ply:ExitVehicle() end
    ply:SetPos(pos)
end

local actions = {}

-- Players list for the Players page
actions.players = { perm = nil, run = function(ply)
    local list = {}
    for _, p in ipairs(player.GetAll()) do
        local pos = p:GetPos()
        list[#list + 1] = {
            id = p:UserID(),
            name = p:Nick(),
            health = p:Health(),
            maxHealth = p:GetMaxHealth(),
            alive = p:Alive(),
            bot = p:IsBot(),
            admin = GA.Admins[p:UserID()] ~= nil,
            vehicle = p:InVehicle(),
            pos = { math.Round(pos.x), math.Round(pos.y), math.Round(pos.z) },
        }
    end
    return true, { players = list, maxPlayers = game.MaxPlayers() }
end }

-- =============================================
-- Main page: player mode, teleport, vehicle, heal, clear area
-- =============================================
local function resetMode(ply)
    local m = modes[ply:UserID()]
    if ply:GetMoveType() == MOVETYPE_NOCLIP then ply:SetMoveType(MOVETYPE_WALK) end
    if ply:HasGodMode() then ply:GodDisable() end
    if m and m.jump then
        ply:SetJumpPower(m.jump)
        ply:SetRunSpeed(m.run)
        ply:SetWalkSpeed(m.walk)
    end
    modes[ply:UserID()] = nil
end

actions.playerMode = { perm = "players.playermode", run = function(ply, args)
    local mode = tostring(args.mode or "normal")
    local current = modes[ply:UserID()] and modes[ply:UserID()].mode or "normal"
    -- Picking the mode you're already in goes back to normal, like txAdmin
    if mode == current then mode = "normal" end
    resetMode(ply)
    if mode == "noclip" then
        ply:SetMoveType(MOVETYPE_NOCLIP)
    elseif mode == "god" then
        ply:GodEnable()
    elseif mode == "superjump" then
        modes[ply:UserID()] = { jump = ply:GetJumpPower(), run = ply:GetRunSpeed(), walk = ply:GetWalkSpeed() }
        ply:SetJumpPower(ply:GetJumpPower() * 3)
        ply:SetRunSpeed(ply:GetRunSpeed() * 1.5)
        ply:SetWalkSpeed(ply:GetWalkSpeed() * 1.5)
    elseif mode ~= "normal" then
        return false, "Unknown player mode."
    end
    if mode ~= "normal" then
        modes[ply:UserID()] = modes[ply:UserID()] or {}
        modes[ply:UserID()].mode = mode
    end
    local logText = { noclip = "enabled noclip", god = "enabled god mode", superjump = "enabled super jump", normal = "became mortal (standard mode)" }
    menuLog(ply, logText[mode], "playerModeChanged")
    return true, { mode = mode }
end }

actions.tpCoords = { perm = "players.teleport", run = function(ply, args)
    local x, y, z = tonumber(args.x), tonumber(args.y), tonumber(args.z)
    if not x or not y or not z then return false, GA.T("nui_menu.page_main.teleport.coords.dialog_error") end
    teleport(ply, Vector(x, y, z))
    menuLog(ply, ("teleported to coordinates (x=%.3f, y=%.3f, z=%.3f)"):format(x, y, z), "teleportCoords")
    return true
end }

actions.tpWaypoint = { perm = "players.teleport", run = function(ply)
    local pos = GA.Map.GetWaypoint(ply)
    if not pos then return false, GA.T("nui_menu.page_main.teleport.waypoint.error") end
    teleport(ply, pos + Vector(0, 0, 8))
    menuLog(ply, ("teleported to their waypoint (x=%.3f, y=%.3f, z=%.3f)"):format(pos.x, pos.y, pos.z), "teleportWaypoint")
    return true
end }

actions.tpBack = { perm = "players.teleport", run = function(ply)
    local pos = lastPos[ply:UserID()]
    if not pos then return false, GA.T("nui_menu.page_main.teleport.back.error") end
    teleport(ply, pos)
    menuLog(ply, "teleported back to their last position", "teleportBack")
    return true
end }

local function vehicleList()
    local names = {}
    for name in pairs(list.Get("Vehicles")) do names[#names + 1] = name end
    table.sort(names)
    return names
end

actions.vehicleList = { perm = "menu.vehicle", run = function()
    return true, { vehicles = vehicleList() }
end }

actions.vehicleSpawn = { perm = "menu.vehicle", run = function(ply, args)
    local wanted = string.lower(string.Trim(tostring(args.name or "")))
    local vehicles = list.Get("Vehicles")
    local key
    for name, v in pairs(vehicles) do
        if string.lower(name) == wanted or string.lower(v.Name or "") == wanted then key = name break end
    end
    if not key then
        return false, GA.T("nui_menu.page_main.vehicle.spawn.dialog_error", { modelName = args.name })
    end
    local vt = vehicles[key]
    local ent = ents.Create(vt.Class)
    if not IsValid(ent) then return false, "Could not create " .. vt.Class end
    ent:SetModel(vt.Model)
    if vt.KeyValues then
        for k, v in pairs(vt.KeyValues) do ent:SetKeyValue(k, v) end
    end
    local ang = Angle(0, ply:EyeAngles().y - 90, 0)
    ent:SetPos(ply:GetPos() + Vector(0, 0, 20))
    ent:SetAngles(ang)
    ent:Spawn()
    ent:Activate()
    ent.VehicleName = key
    ent.VehicleTable = vt
    ent.ClassOverride = vt.Class
    if ent.SetVehicleClass then ent:SetVehicleClass(key) end
    if IsValid(ent:GetPhysicsObject()) then ent:GetPhysicsObject():Wake() end
    ply:EnterVehicle(ent)
    if ply.AddCleanup then ply:AddCleanup("vehicles", ent) end
    menuLog(ply, "spawned a vehicle (" .. key .. ")", "spawnVehicle")
    return true
end }

local function targetVehicle(ply)
    if ply:InVehicle() then return ply:GetVehicle() end
    local tr = ply:GetEyeTrace()
    if IsValid(tr.Entity) and tr.Entity:IsVehicle() then return tr.Entity end
end

actions.vehicleDelete = { perm = "menu.vehicle", run = function(ply)
    local veh = targetVehicle(ply)
    if not IsValid(veh) then return false, GA.T("nui_menu.page_main.vehicle.not_in_veh_error") end
    if ply:InVehicle() then ply:ExitVehicle() end
    veh:Remove()
    menuLog(ply, "deleted a vehicle", "deleteVehicle")
    return true
end }

actions.vehicleBoost = { perm = "menu.vehicle", run = function(ply)
    if not ply:InVehicle() then return false, GA.T("nui_menu.page_main.vehicle.not_in_veh_error") end
    local veh = ply:GetVehicle()
    if veh.gmAdminBoosted then return false, GA.T("nui_menu.page_main.vehicle.boost.already_boosted") end
    local phys = veh:GetPhysicsObject()
    if not IsValid(phys) then return false, GA.T("nui_menu.page_main.vehicle.boost.unsupported_class") end
    veh.gmAdminBoosted = true
    if veh.GetVehicleParams and veh.SetVehicleParams then
        local params = veh:GetVehicleParams()
        if params and params.engine then
            params.engine.horsepower = (params.engine.horsepower or 300) * 2
            params.engine.maxSpeed = (params.engine.maxSpeed or 100) * 1.6
            params.engine.maxRevSpeed = (params.engine.maxRevSpeed or 100) * 1.6
            veh:SetVehicleParams(params)
        end
    end
    local dir = ply:GetAimVector()
    dir.z = 0
    dir:Normalize()
    phys:SetVelocity(phys:GetVelocity() + dir * 800)
    menuLog(ply, "boosted their vehicle", "vehicleBoost")
    return true
end }

actions.healSelf = { perm = "players.heal", run = function(ply)
    if not ply:Alive() then ply:Spawn() end
    ply:SetHealth(ply:GetMaxHealth())
    menuLog(ply, "healed themself", "healSelf")
    return true
end }

actions.healAll = { perm = "players.heal", run = function(ply)
    for _, p in ipairs(player.GetAll()) do
        if not p:Alive() then p:Spawn() end
        p:SetHealth(p:GetMaxHealth())
    end
    menuLog(ply, "healed all players", "healAll")
    return true
end }

-- Clears things players spawned (props, vehicles, NPCs, items, loose weapons) around the admin
local CLEAR_CLASSES = { "^prop_", "^gmod_", "^npc_", "^item_", "^weapon_", "^sent_", "^ent_", "^edit_" }
actions.clearArea = { perm = "menu.clear_area", run = function(ply, args)
    local radius = tonumber(args.radius)
    if not radius or radius < 0 or radius > 300 then return false, GA.T("nui_menu.page_main.clear_area.dialog_error") end
    local units = radius * 52.49
    local count = 0
    for _, ent in ipairs(ents.FindInSphere(ply:GetPos(), units)) do
        if IsValid(ent) and not ent:IsPlayer() and not ent:CreatedByMap() and not IsValid(ent:GetOwner()) then
            local class = ent:GetClass()
            local clear = ent:IsVehicle() or (ent.Spawnable and scripted_ents.GetStored(class) ~= nil)
            if not clear then
                for _, pattern in ipairs(CLEAR_CLASSES) do
                    if class:find(pattern) then clear = true break end
                end
            end
            if clear and class ~= "gmod_hands" and not IsValid(ent:GetParent()) then
                ent:Remove()
                count = count + 1
            end
        end
    end
    menuLog(ply, ("cleared an area with %dm radius (%d entities)"):format(radius, count), "clearArea")
    return true
end }

-- =============================================
-- Player window: interaction and troll
-- =============================================
actions["goto"] = { perm = "players.teleport", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return notFound() end
    teleport(ply, t:GetPos() + t:GetForward() * -60 + Vector(0, 0, 10))
    menuLog(ply, "teleported to " .. t:Nick(), "teleportPlayer")
    return true
end }

actions.bring = { perm = "players.teleport", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return notFound() end
    lastPos[t:UserID()] = t:GetPos()
    if t:InVehicle() then t:ExitVehicle() end
    t:SetPos(ply:GetPos() + ply:GetForward() * 60 + Vector(0, 0, 10))
    menuLog(ply, "brought " .. t:Nick(), "summonPlayer")
    return true
end }

actions.freeze = { perm = "players.freeze", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return notFound() end
    if t == ply then return false, GA.T("nui_menu.player_modal.actions.interaction.notifications.freeze_yourself") end
    local state = not frozen[t:UserID()]
    frozen[t:UserID()] = state or nil
    t:Freeze(state)
    if state then GA.Notify(t, GA.T("nui_menu.frozen.was_frozen")) end
    menuLog(ply, (state and "froze " or "unfroze ") .. t:Nick(), "freezePlayer")
    return true, { message = GA.T(state and "nui_menu.frozen.froze_player" or "nui_menu.frozen.unfroze_player") }
end }

actions.heal = { perm = "players.heal", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return notFound() end
    if not t:Alive() then t:Spawn() end
    t:SetHealth(t:GetMaxHealth())
    menuLog(ply, "healed " .. t:Nick(), "healPlayer")
    return true
end }

actions.slay = { perm = "players.troll", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return notFound() end
    t:Kill()
    menuLog(ply, "slayed " .. t:Nick(), "slayPlayer")
    return true
end }

actions.spectate = { perm = "players.spectate", run = function(ply, args)
    local t = targetPlayer(args)
    if IsValid(t) and t ~= ply then
        lastPos[ply:UserID()] = ply:GetPos()
        ply:Spectate(OBS_MODE_IN_EYE)
        ply:SpectateEntity(t)
        menuLog(ply, "started spectating " .. t:Nick(), "spectatePlayer")
    else
        ply:UnSpectate()
        ply:Spawn()
    end
    return true
end }

-- Leaving spectate: jump or use the menu again
hook.Add("KeyPress", "gmAdmin_StopSpectate", function(ply, key)
    if key == IN_JUMP and ply:GetObserverMode() == OBS_MODE_IN_EYE and GA.IsAdmin(ply) then
        local pos = lastPos[ply:UserID()]
        ply:UnSpectate()
        ply:Spawn()
        if pos then ply:SetPos(pos) end
    end
end)

actions.drunk = { perm = "players.troll", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return notFound() end
    net.Start(GA.NET.drunk) net.WriteFloat(30) net.Send(t)
    menuLog(ply, "made " .. t:Nick() .. " drunk", "drunkEffect")
    return true
end }

actions.ignite = { perm = "players.troll", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return notFound() end
    t:Ignite(10)
    menuLog(ply, "set " .. t:Nick() .. " on fire", "setOnFire")
    return true
end }

-- Wild attack: a pack of fast headcrabs that only go after the target
actions.wildAttack = { perm = "players.troll", run = function(ply, args)
    local t = targetPlayer(args)
    if not IsValid(t) then return notFound() end
    for i = 1, 3 do
        local ang = math.rad(i * 120)
        local npc = ents.Create("npc_headcrab_fast")
        if IsValid(npc) then
            npc:SetPos(t:GetPos() + Vector(math.cos(ang) * 150, math.sin(ang) * 150, 10))
            npc:Spawn()
            npc:Activate()
            for _, other in ipairs(player.GetAll()) do
                npc:AddEntityRelationship(other, other == t and D_HT or D_NU, 99)
            end
            npc:SetEnemy(t)
            timer.Simple(30, function() if IsValid(npc) then npc:Remove() end end)
        end
    end
    menuLog(ply, "sent a wild attack on " .. t:Nick(), "wildAttack")
    return true
end }

-- =============================================
-- Through the panel API (saved in the gmAdmin database, same as the web panel)
-- =============================================
local function apiDone(done)
    return function(ok, resp)
        if not istable(resp) then return done(false, "No answer from gmAdmin.") end
        if resp.error then return done(false, resp.error) end
        if resp.logout then return done(false, resp.reason or "not authorized") end
        if resp.type == "error" or resp.type == "danger" then return done(false, resp.msg or resp.message or "Failed.") end
        done(true, {})
    end
end

local function panelPlayerAction(action, bodyKeys, perm)
    return { perm = perm, async = true, run = function(ply, args, done)
        local t = targetPlayer(args)
        if not IsValid(t) then return done(false, "Player not found.") end
        local body = {}
        for _, key in ipairs(bodyKeys) do body[key] = args[key] end
        local path = ("/player/%s?mutex=%s&netid=%d"):format(action, GA.Runtime.mutex or "", t:UserID())
        GA.AdminApi(ply, "POST", path, body, apiDone(done))
    end }
end
actions.warn = panelPlayerAction("warn", { "reason" }, "players.warn")
actions.kick = panelPlayerAction("kick", { "reason" }, "players.kick")
actions.ban = panelPlayerAction("ban", { "reason", "duration" }, "players.ban")
actions.dm = panelPlayerAction("message", { "message" }, "players.direct_message")
actions.saveNote = panelPlayerAction("save_note", { "note" }, nil)
actions.whitelist = panelPlayerAction("whitelist", { "status" }, "players.whitelist")

actions.playerDetails = { perm = nil, async = true, run = function(ply, args, done)
    local t = targetPlayer(args)
    if not IsValid(t) then
        return done(false, GA.T("nui_menu.player_modal.misc.target_not_found", { target = tostring(args.target) }))
    end
    local path = ("/player?mutex=%s&netid=%d"):format(GA.Runtime.mutex or "", t:UserID())
    GA.AdminApi(ply, "GET", path, nil, function(ok, resp)
        if not istable(resp) then return done(false, "No answer from gmAdmin.") end
        if resp.error or resp.logout then return done(false, resp.error or resp.reason) end
        done(true, resp)
    end)
end }

actions.revoke = { perm = nil, async = true, run = function(ply, args, done)
    GA.AdminApi(ply, "POST", "/history/revokeAction", { actionId = tostring(args.actionId or "") }, apiDone(done))
end }

-- Add Admin: through the panel's own admin API, so the panel checks the permissions
-- (manage.admins, and that you can't give permissions you don't have yourself)
local function addAdminRequest(ply, name, steamId, perms, done)
    GA.AdminApi(ply, "POST", "/adminManager/add", {
        name = name, citizenfxID = steamId, discordID = "", permissions = perms,
    }, function(ok, resp)
        if not istable(resp) then return done(false, "No answer from gmAdmin.") end
        if resp.type == "showPassword" then return done(true, { name = name, password = resp.password }) end
        local msg = resp.message or resp.error or "Failed."
        done(false, (msg:gsub("<br>", " "):gsub("%*%*", "")))
    end)
end

actions.addAdmin = { perm = "manage.admins", async = true, run = function(ply, args, done)
    local steamId = string.Trim(tostring(args.steamId or ""))
    local name = string.Trim(tostring(args.name or ""))
    if steamId == "" then return done(false, "Enter a SteamID64.") end
    if name == "" then return done(false, "Enter an account name.") end
    local perms = {}
    for _, p in ipairs(istable(args.permissions) and args.permissions or {}) do
        if isstring(p) then perms[#perms + 1] = p end
    end
    -- A name taken from the Steam name gets a number added if another admin already has it
    local attempt = 1
    local function try(tryName)
        addAdminRequest(ply, tryName, steamId, perms, function(ok, data)
            if not ok and args.autoName and attempt < 9 and tostring(data):find("already taken", 1, true) then
                attempt = attempt + 1
                local base = name:sub(1, 18)
                return try(base .. attempt)
            end
            if ok then menuLog(ply, ("added %s (%s) as an admin"):format(data.name, steamId), "addAdmin") end
            done(ok, data)
        end)
    end
    try(name)
end }

actions.announce = { perm = "announcement", async = true, run = function(ply, args, done)
    GA.AdminApi(ply, "POST", "/fxserver/commands", { action = "admin_broadcast", parameter = tostring(args.message or "") }, function(ok, resp)
        if not istable(resp) then return done(false, "No answer from gmAdmin.") end
        if resp.type == "error" or resp.error then return done(false, resp.msg or resp.error) end
        done(true, {}) -- the announcement itself is the confirmation
    end)
end }

--- Plugins/gamemodes can add menu actions: GMADMIN.RegisterMenuAction("name", { perm = "...", run = fn(ply, args) })
function GA.RegisterMenuAction(name, def)
    actions[name] = def
end

--- Runs a menu action for an admin, same checks as the in-game menu. cb(ok, dataOrError)
function GA.RunMenuAction(ply, action, args, cb)
    if not GA.IsAdmin(ply) then return cb(false, GA.T("nui_menu.misc.menu_not_admin")) end
    local def = actions[action]
    if not def then return cb(false, "Unknown action.") end
    if def.perm and not GA.AdminHasPerm(ply, def.perm) then
        return cb(false, GA.T("nui_menu.misc.no_perms"))
    end
    if def.async then
        def.run(ply, args or {}, cb)
    else
        local ok, a, b = pcall(def.run, ply, args or {})
        if not ok then
            GA.PrintError("Menu action '" .. action .. "' failed: " .. tostring(a))
            return cb(false, tostring(a))
        end
        cb(a, b)
    end
end

net.Receive(GA.NET.menuRequest, function(_, ply)
    local reqId = net.ReadUInt(16)
    local action = net.ReadString()
    local args = util.JSONToTable(net.ReadString()) or {}
    GA.RunMenuAction(ply, action, args, function(ok, data)
        if not IsValid(ply) then return end
        if not ok and isstring(data) then data = { error = data } end
        net.Start(GA.NET.menuResponse)
            net.WriteUInt(reqId, 16)
            net.WriteBool(ok and true or false)
            net.WriteString(util.TableToJSON(istable(data) and data or {}))
        net.Send(ply)
    end)
end)
