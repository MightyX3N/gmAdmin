-- Players: join/leave events, ban/whitelist check on join, and the kick/ban/warn/message events.
local GA = GMADMIN

GA.Connecting = GA.Connecting or {} -- [userid] = { name, ids, sid64 }
local joinCache = {} -- [sid64] = { allow = bool, reason = string, expires = number }
local pendingChecks = {} -- [sid64] = true
local pendingWarnings = {} -- [userid] = actionId

local ALLOW_CACHE_SECS = 60
local DENY_CACHE_SECS = 30


--- Identifiers in txAdmin's format: steam:<SteamID64>, ip:<address>
function GA.IdsFrom(sid64, address)
    local ids = {}
    if isstring(sid64) and sid64:match("^7656119%d+$") then
        ids[#ids + 1] = "steam:" .. sid64
    end
    if isstring(address) then
        local ip = address:match("^([%d%.]+)")
        if ip and ip ~= "0.0.0.0" then ids[#ids + 1] = "ip:" .. ip end
    end
    return ids
end

function GA.GetPlayerIds(ply)
    if not IsValid(ply) or ply:IsBot() then return {} end
    return GA.IdsFrom(ply:SteamID64(), ply:IPAddress())
end

local function kickUserId(userid, message)
    local ply = Player(userid)
    if IsValid(ply) then
        ply:Kick(message)
    else
        game.KickID(userid, message)
    end
end

local function findUserIdBySid64(sid64)
    for userid, data in pairs(GA.Connecting) do
        if data.sid64 == sid64 then return userid end
    end
    for _, ply in ipairs(player.GetAll()) do
        if ply:SteamID64() == sid64 then return ply:UserID() end
    end
end


-- =============================================
-- Player list (the panel's playerlist uses the userid as the player's net id)
-- =============================================
gameevent.Listen("player_connect")
hook.Add("player_connect", "gmAdmin_PlayerConnect", function(data)
    local userid = data.userid
    local sid64 = (not data.bot or data.bot == 0) and util.SteamIDTo64(data.networkid or "") or nil
    if sid64 == "0" then sid64 = nil end
    local ids = GA.IdsFrom(sid64, data.address)
    local name = string.sub(data.name or "unknown", 1, 128)
    GA.Connecting[userid] = { name = name, ids = ids, sid64 = sid64 }

    -- Denied while the join check was still running
    local cached = sid64 and joinCache[sid64]
    if cached and not cached.allow and cached.expires > CurTime() then
        timer.Simple(0, function() kickUserId(userid, cached.reason) end)
        return
    end

    GA.QueueEvent({
        type = "txAdminPlayerlistEvent",
        event = "playerJoining",
        id = userid,
        player = { name = name, ids = ids, hwids = {} },
    })
end)

gameevent.Listen("player_disconnect")
hook.Add("player_disconnect", "gmAdmin_PlayerDisconnect", function(data)
    local userid = data.userid
    if not GA.Connecting[userid] then return end
    GA.Connecting[userid] = nil
    if pendingWarnings[userid] then
        GA.Print(("Player #%s left without accepting the warning [%s]"):format(userid, pendingWarnings[userid]))
        pendingWarnings[userid] = nil
    end
    -- Categories use the same numbers as FXServer's drop reasons, so the Player Drops page understands them:
    -- 1 kicked by something on the server, 2 player left, 5 timed out, 7 server shutdown
    local reason = data.reason or "unknown"
    local lower = string.lower(reason)
    local category, resource = 2, ""
    if GA.ShuttingDown then
        category, resource, reason = 1, "monitor", "server_shutting_down"
    elseif lower:find("[gmadmin]", 1, true) then
        category, resource = 1, "monitor"
    elseif lower:find("timed out", 1, true) or lower:find("lost connection", 1, true) then
        category = 5
    elseif lower:find("kicked", 1, true) or lower:find("banned", 1, true) then
        category, resource = 1, "server"
    end
    GA.QueueEvent({
        type = "txAdminPlayerlistEvent",
        event = "playerDropped",
        id = userid,
        reason = reason,
        resource = resource,
        category = category,
    })
end)

-- Players that were already on the server when the addon loaded (lua refresh / changelevel)
hook.Add("gmAdmin_Ready", "gmAdmin_ExistingPlayers", function()
    for _, ply in ipairs(player.GetAll()) do
        local userid = ply:UserID()
        if not GA.Connecting[userid] then
            local ids = GA.GetPlayerIds(ply)
            GA.Connecting[userid] = { name = ply:Nick(), ids = ids, sid64 = ply:SteamID64() }
            GA.QueueEvent({
                type = "txAdminPlayerlistEvent",
                event = "playerJoining",
                id = userid,
                player = { name = ply:Nick(), ids = ids, hwids = {} },
            })
        end
    end
end)


-- =============================================
-- Ban / whitelist check
-- CheckPassword can't wait for HTTP, so: cached results are applied there right away,
-- otherwise the player is let in and kicked while loading if gmAdmin says no.
-- =============================================
local function runJoinCheck(sid64, address, name, attempt)
    attempt = attempt or 1
    pendingChecks[sid64] = true
    GA.Post("/player/checkJoin", {
        playerIds = GA.IdsFrom(sid64, address),
        playerHwids = {},
        playerName = name,
    }, function(ok, code, resp)
        if ok and istable(resp) and isbool(resp.allow) then
            pendingChecks[sid64] = nil
            if resp.allow then
                joinCache[sid64] = { allow = true, expires = CurTime() + ALLOW_CACHE_SECS }
            else
                local reason = isstring(resp.reason) and resp.reason or "[gmAdmin] You can't join this server."
                joinCache[sid64] = { allow = false, reason = reason, expires = CurTime() + DENY_CACHE_SECS }
                local userid = findUserIdBySid64(sid64)
                if userid then kickUserId(userid, reason) end
                GA.Logger("tx", "playerJoinDenied", { reason = "ban/whitelist: " .. tostring(name) })
            end
            return
        end

        GA.PrintError("Checking banlist/whitelist failed (" .. tostring(code) .. "): " .. tostring(resp and (resp.error or resp.reason)))
        if attempt < 3 then
            timer.Simple(5, function() runJoinCheck(sid64, address, name, attempt + 1) end)
        else
            pendingChecks[sid64] = nil
            local userid = findUserIdBySid64(sid64)
            if userid then
                kickUserId(userid, "[gmAdmin] Failed to validate your banlist/whitelist status. Try again in a few minutes.")
            end
        end
    end)
end

hook.Add("CheckPassword", "gmAdmin_JoinCheck", function(sid64, address, svPassword, clPassword, name)
    if GA.ShuttingDown then
        return false, "[gmAdmin] Server is shutting down, try again in a few seconds."
    end
    if not GA.Features.checkPlayerJoin or not GA.Ready then return end

    local cached = joinCache[sid64]
    if cached and cached.expires > CurTime() then
        if not cached.allow then return false, cached.reason end
        return
    end
    if not pendingChecks[sid64] then
        runJoinCheck(sid64, address, name)
    end
end)


-- =============================================
-- Events from gmAdmin
-- =============================================
local function authorName(data, hideKey)
    if GA.Features[hideKey] then return GA.ServerName() end
    return data.author or "anonym"
end

GA.EventHandlers.announcement = function(data)
    local author = authorName(data, "hideAdminInMessages")
    if not GA.Features.hideDefaultAnnouncement then
        net.Start(GA.NET.announcement)
            net.WriteString(GA.T("nui_menu.misc.announcement_title", { author = author }))
            net.WriteString(data.message or "")
        net.Broadcast()
    end
    GA.LogChatMessage("(Broadcast) " .. author, data.message or "")
end

GA.EventHandlers.scheduledRestart = function(data)
    if not GA.Features.hideDefaultScheduledRestartWarning then
        net.Start(GA.NET.announcement)
            net.WriteString(GA.T("nui_menu.misc.announcement_title", { author = "gmAdmin" }))
            net.WriteString(data.translatedMessage or "")
        net.Broadcast()
    end
    GA.LogChatMessage("(Broadcast) gmAdmin", data.translatedMessage or "")
end

GA.EventHandlers.playerDirectMessage = function(data)
    local author = authorName(data, "hideAdminInMessages")
    local ply = Player(tonumber(data.target) or -1)
    if IsValid(ply) and not GA.Features.hideDefaultDirectMessage then
        net.Start(GA.NET.directMessage)
            net.WriteString(GA.T("nui_menu.misc.directmessage_title", { author = author }))
            net.WriteString(data.message or "")
        net.Send(ply)
    end
    GA.LogChatMessage("(DM) " .. author, data.message or "")
end

GA.EventHandlers.playerKicked = function(data)
    if not isnumber(data.target) or not isstring(data.dropMessage) then
        return GA.PrintError("[playerKicked] invalid event data")
    end
    timer.Simple(0, function() -- let other addons read the player first
        if data.target == -1 then
            GA.Print("Kicking everyone: " .. tostring(data.reason))
            for _, ply in ipairs(player.GetAll()) do ply:Kick("[gmAdmin] " .. data.dropMessage) end
        else
            GA.Print("Kicking #" .. data.target .. ": " .. tostring(data.reason))
            kickUserId(data.target, "[gmAdmin] " .. data.dropMessage)
        end
    end)
end

local function sendWarning(ply, data, isNew)
    local author = authorName(data, "hideAdminInPunishments")
    pendingWarnings[ply:UserID()] = data.actionId
    net.Start(GA.NET.warning)
        net.WriteString(author)
        net.WriteString(data.reason or "")
        net.WriteString(data.actionId or "")
        net.WriteBool(isNew ~= false)
        net.WriteString(GA.T("nui_warning.title"))
        net.WriteString(GA.T("nui_warning.warned_by"))
        net.WriteString(GA.T("nui_warning.stale_message"))
        -- the client counts down, so it gets the text with the count still to fill in
        net.WriteString((GA.Phrases["nui_warning.instruction"] or "Hold %{key} for %{smart_count} seconds to dismiss this message."):Replace("%{key}", "%R%"))
        net.WriteString(GA.T("nui_warning.dismiss_key"))
    net.Send(ply)
end

GA.EventHandlers.playerWarned = function(data, isNew)
    if GA.Features.hideDefaultWarning then return end
    local ply = Player(tonumber(data.targetNetId) or -1)
    if not IsValid(ply) then
        GA.Print(("Ignoring warning for disconnected player #%s %s"):format(tostring(data.targetNetId), tostring(data.targetName)))
        return
    end
    sendWarning(ply, data, isNew)
    GA.Print(("Warning player #%s %s for %s"):format(data.targetNetId, tostring(data.targetName), tostring(data.reason)))
end

net.Receive(GA.NET.ackWarning, function(_, ply)
    local actionId = net.ReadString()
    if pendingWarnings[ply:UserID()] == actionId then
        GA.QueueEvent({ type = "txAdminAckWarning", actionId = actionId })
        pendingWarnings[ply:UserID()] = nil
    end
end)

GA.EventHandlers.playerBanned = function(data)
    local targets = {}
    for _, id in ipairs(data.targetIds or {}) do targets[id] = true end
    -- Banned ids can't rejoin until the cache expires, the check catches them after that
    for id in pairs(targets) do
        local sid64 = id:match("^steam:(%d+)$")
        if sid64 then
            joinCache[sid64] = { allow = false, reason = "[gmAdmin] " .. (data.kickMessage or "Banned"), expires = CurTime() + DENY_CACHE_SECS }
        end
    end
    timer.Simple(0, function()
        local count = 0
        for userid, info in pairs(GA.Connecting) do
            for _, id in ipairs(info.ids or {}) do
                if targets[id] then
                    GA.Print("[ban] Kicking #" .. userid .. ": " .. tostring(data.reason))
                    kickUserId(userid, "[gmAdmin] " .. (data.kickMessage or "Banned"))
                    count = count + 1
                    break
                end
            end
        end
        if count == 0 then GA.Print("[ban] No players found to kick") end
    end)
end

GA.EventHandlers.serverShuttingDown = function(data)
    GA.Print("Server shutting down. Kicking all players.")
    GA.ShuttingDown = true
    for _, ply in ipairs(player.GetAll()) do
        ply:Kick("[gmAdmin] " .. (data.message or "Server shutting down"))
    end
end

-- Revoking a ban/whitelist change should not wait for the cache
GA.EventHandlers.actionRevoked = function() joinCache = {} end
GA.EventHandlers.playerWhitelisted = function() joinCache = {} end
GA.EventHandlers.whitelistPlayer = function() joinCache = {} end
GA.EventHandlers.whitelistPreApproval = function() joinCache = {} end
GA.EventHandlers.whitelistRequest = function() joinCache = {} end
