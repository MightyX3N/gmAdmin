-- Server log (the "Server Log" page in gmAdmin): chat, deaths and anything addons send with GMADMIN.Log.
local GA = GMADMIN
local buffer = {}

local function logger(src, logType, data)
    buffer[#buffer + 1] = { src = src, type = logType, data = data or false }
end
GA.Logger = logger

--- For gamemodes/addons: GMADMIN.Log(ply or nil, "bought a car for $500")
function GA.Log(ply, message)
    local src = IsValid(ply) and ply:UserID() or "tx"
    logger(src, "Custom", { message = tostring(message) })
end

timer.Create("gmAdmin_LogFlush", 1, 0, function()
    if #buffer == 0 or not GA.Ready then return end
    local ts = os.time() * 1000
    for i = 1, #buffer do
        buffer[i].ts = ts + math.min(i - 1, 999)
    end
    GA.QueueEvent({ type = "txAdminLogData", logs = buffer })
    buffer = {}
end)

hook.Add("gmAdmin_Ready", "gmAdmin_LoggerStarted", function()
    logger("tx", "LoggerStarted", {
        gameName = "gmod",
        gamemode = engine.ActiveGamemode(),
        map = game.GetMap(),
        resources = {},
    })
end)

hook.Add("PlayerSay", "gmAdmin_LogChat", function(ply, text, teamChat)
    if not IsValid(ply) then return end
    logger(ply:UserID(), "ChatMessage", { author = ply:Nick(), text = (teamChat and "(team) " or "") .. text })
end)

hook.Add("PlayerDeath", "gmAdmin_LogDeath", function(victim, inflictor, attacker)
    if not IsValid(victim) then return end
    local cause = "unknown"
    if IsValid(inflictor) then
        if inflictor:IsPlayer() and IsValid(inflictor:GetActiveWeapon()) then
            cause = inflictor:GetActiveWeapon():GetClass()
        else
            cause = inflictor:GetClass()
        end
    end
    local killer = false
    if IsValid(attacker) and attacker:IsPlayer() and attacker ~= victim then
        killer = attacker:UserID()
    elseif attacker == victim then
        cause = "suicide"
    end
    logger(victim:UserID(), "DeathNotice", { cause = cause, killer = killer })
end)

-- Announcements and DMs also show in the server log
function GA.LogChatMessage(author, text)
    logger("tx", "ChatMessage", { author = author, text = text })
end
