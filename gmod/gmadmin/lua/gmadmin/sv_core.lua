-- Connection to the gmAdmin panel: settings, HTTP calls, heartbeats and incoming events.
local GA = GMADMIN

GA.Runtime = GA.Runtime or {}
GA.Features = GA.Features or {}
GA.Phrases = GA.Phrases or {}
GA.EventHandlers = GA.EventHandlers or {}
GA.EventQueue = GA.EventQueue or {}
GA.Ready = false
GA.ShuttingDown = false

for _, name in pairs(GA.NET) do
    util.AddNetworkString(name)
end

-- Timers and heartbeats must keep running on an empty server, otherwise gmAdmin
-- thinks the server froze and restarts it.
RunConsoleCommand("sv_hibernate_think", "1")


--- Reads data/gmadmin/runtime.json written by gmAdmin right before the server started
function GA.LoadRuntime()
    local raw = file.Read("gmadmin/runtime.json", "DATA")
    if not raw then
        GA.PrintError("data/gmadmin/runtime.json not found. This addon only works when the server is started by gmAdmin.")
        return false
    end
    local data = util.JSONToTable(raw)
    if not istable(data) or not isstring(data.host) or not isstring(data.token) then
        GA.PrintError("data/gmadmin/runtime.json is invalid.")
        return false
    end
    GA.Runtime = data
    GA.Features = istable(data.features) and data.features or {}
    GA.Phrases = istable(data.phrases) and data.phrases or {}
    return true
end

function GA.T(key, vars)
    return GA.Format(GA.Phrases[key] or key, vars)
end

function GA.ServerName()
    return GA.Features.serverName or GetHostName()
end


--- POST json to gmAdmin. cb(ok, httpCode, responseTable)
function GA.Post(path, body, cb, extraHeaders)
    if not GA.Runtime.host then
        if cb then cb(false, 0, nil) end
        return
    end
    body = body or {}
    body.txAdminToken = GA.Runtime.token
    local headers = extraHeaders or {}
    HTTP({
        url = "http://" .. GA.Runtime.host .. path,
        method = "POST",
        type = "application/json",
        body = util.TableToJSON(body),
        headers = headers,
        timeout = 15,
        success = function(code, respBody)
            if cb then cb(code == 200, code, util.JSONToTable(respBody or "") or {}) end
        end,
        failed = function(reason)
            if cb then cb(false, 0, { error = reason }) end
        end,
    })
end

--- Calls a panel API route on behalf of an in-game admin (same as txAdmin's NUI web pipe).
--- The panel checks the admin's permissions from their identifiers.
function GA.AdminApi(ply, method, path, body, cb)
    local headers = {
        ["X-TxAdmin-Token"] = GA.Runtime.token,
        ["X-TxAdmin-Identifiers"] = table.concat(GA.GetPlayerIds(ply), ","),
    }
    HTTP({
        url = "http://" .. GA.Runtime.host .. path,
        method = method,
        type = "application/json",
        body = body and util.TableToJSON(body) or nil,
        headers = headers,
        timeout = 15,
        success = function(code, respBody)
            if cb then cb(code == 200, util.JSONToTable(respBody or "") or {}) end
        end,
        failed = function(reason)
            if cb then cb(false, { error = reason }) end
        end,
    })
end


--- Queues a payload for the batched /intercom/events call
function GA.QueueEvent(payload)
    GA.EventQueue[#GA.EventQueue + 1] = payload
end

local function flushEvents()
    if #GA.EventQueue == 0 or not GA.Ready then return end
    local batch = GA.EventQueue
    GA.EventQueue = {}
    GA.Post("/intercom/events", { events = batch }, function(ok, code, resp)
        if not ok then
            -- Put them back, unless the queue already grew too big
            if #GA.EventQueue < 2000 then
                for i = #batch, 1, -1 do table.insert(GA.EventQueue, 1, batch[i]) end
            end
            GA.PrintError("Failed to send events to gmAdmin (" .. tostring(code) .. "): " .. tostring(resp and resp.error))
        end
    end)
end


--- For gmAdmin plugins: GMADMIN.SendPluginEvent("pluginid", { anything = "json" })
--- The plugin receives it with api.onServerEvent(handler)
function GA.SendPluginEvent(pluginId, data)
    GA.QueueEvent({ type = "gmAdminPluginEvent", plugin = tostring(pluginId), data = data or {} })
end


--- Heartbeat, gmAdmin restarts the server if these stop
local hbFails = 0
local function heartbeat()
    GA.Post("/intercom/monitor", {}, function(ok, code)
        if ok then
            if hbFails > 0 then GA.Print("Connection to gmAdmin is back.") end
            hbFails = 0
        else
            hbFails = hbFails + 1
            if hbFails == 3 then
                GA.PrintError("Heartbeats to gmAdmin are failing (HTTP " .. tostring(code) .. "). Is the server started with -allowlocalhttp?")
            end
        end
    end)
end


--- Incoming events: gmAdmin writes data/gmadmin/events/<id>.json and runs `gmadmin_event <id>`
local function runEvent(eventName, eventData)
    hook.Run("gmAdmin_Event", eventName, eventData)
    hook.Run("gmAdmin_Event_" .. eventName, eventData)
    local handler = GA.EventHandlers[eventName]
    if handler then
        local ok, err = pcall(handler, eventData)
        if not ok then GA.PrintError("Event handler '" .. eventName .. "' failed: " .. tostring(err)) end
    end
end

concommand.Add("gmadmin_event", function(ply, cmd, args)
    if IsValid(ply) then return end -- server console only
    local id = args[1]
    if not isstring(id) or not id:match("^[%w]+$") then
        return GA.PrintError("gmadmin_event: invalid id")
    end
    local path = "gmadmin/events/" .. id .. ".json"
    local raw = file.Read(path, "DATA")
    file.Delete(path)
    if not raw then
        return GA.PrintError("gmadmin_event: event file not found " .. id)
    end
    local event = util.JSONToTable(raw)
    if not istable(event) or not isstring(event.type) then
        return GA.PrintError("gmadmin_event: invalid event file")
    end
    runEvent(event.type, istable(event.data) and event.data or {})
end)


GA.EventHandlers.configChanged = function(data)
    for k, v in pairs(data) do GA.Features[k] = v end
    GA.Print("Settings updated by gmAdmin.")
end

GA.EventHandlers.reloadRuntime = function()
    if GA.LoadRuntime() then
        GA.Print("Connection settings reloaded.")
    end
end


-- Boot. HTTP is only usable once the server finished loading.
if GA.LoadRuntime() then
    GA.Print("Companion v" .. tostring(GA.Runtime.version) .. " loaded, panel at " .. GA.Runtime.host)
end

hook.Add("Think", "gmAdmin_Start", function()
    hook.Remove("Think", "gmAdmin_Start")
    if not GA.Runtime.host then return end
    GA.Ready = true
    heartbeat()
    timer.Create("gmAdmin_Heartbeat", 3, 0, heartbeat)
    timer.Create("gmAdmin_FlushEvents", 1, 0, flushEvents)
    hook.Run("gmAdmin_Ready")
end)

hook.Add("ShutDown", "gmAdmin_ShutDown", function()
    GA.ShuttingDown = true
end)
