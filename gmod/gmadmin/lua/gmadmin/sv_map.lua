-- gmAdmin's map API. gmAdmin has no map of its own: gamemodes and addons that have one
-- (OpenRP's map, a GPS addon...) tell gmAdmin about it here, and gmAdmin shares it with the
-- panel and plugins (api.map) and uses it in the menu (Teleport > Waypoint).
--
--   GMADMIN.Map.Register("My Map")            -- this server has a map: the menu shows Waypoint
--   GMADMIN.Map.SetWaypoint(ply, pos, label)  -- pos: Vector, or { x =, y = } to find the ground
--   GMADMIN.Map.SetWaypoint(ply, nil)         -- clears it
--   GMADMIN.Map.GetWaypoint(ply)              -- pos, label, source (or nil)
--   hook "gmAdmin_WaypointChanged" (ply, pos or nil, label, source)
local GA = GMADMIN
GA.Map = GA.Map or {}
local waypoints = {} -- [userid] = { pos, label, source }
GA.Map.Providers = GA.Map.Providers or {}

local function sendMapState(target)
    net.Start(GA.NET.mapState)
        net.WriteBool(GA.Map.IsEnabled())
    if target then net.Send(target) else
        local admins = {}
        for _, ply in ipairs(player.GetHumans()) do
            if GA.IsAdmin and GA.IsAdmin(ply) then admins[#admins + 1] = ply end
        end
        net.Send(admins)
    end
end
GA.Map.SendState = sendMapState

function GA.Map.IsEnabled()
    return next(GA.Map.Providers) ~= nil
end

--- Declares that something on this server has a map (shows Waypoint in the menu)
function GA.Map.Register(name)
    name = tostring(name or "addon")
    local wasEnabled = GA.Map.IsEnabled()
    GA.Map.Providers[name] = true
    if not wasEnabled then sendMapState() end
end

--- Finds the ground under x, y (for maps that only know 2D positions). A spot can have
--- several floors (buildings, hills, the 3D skybox far above), so it looks down from a few
--- heights above refZ (the player's height) and takes the floor nearest to it where a player fits.
local HULL_MIN, HULL_MAX = Vector(-16, -16, 0), Vector(16, 16, 72)
local function findGround(x, y, refZ)
    local best
    for _, dz in ipairs({ 64, 512, 2048, 8192 }) do
        local start = Vector(x, y, refZ + dz)
        local tr = util.TraceLine({ start = start, endpos = Vector(x, y, -16384), mask = MASK_PLAYERSOLID })
        if not tr.StartSolid and tr.Hit and not tr.HitSky and not tr.HitNoDraw then
            local fits = util.TraceHull({ start = tr.HitPos + Vector(0, 0, 2), endpos = tr.HitPos + Vector(0, 0, 2),
                mins = HULL_MIN, maxs = HULL_MAX, mask = MASK_PLAYERSOLID })
            if not fits.StartSolid and (not best or math.abs(tr.HitPos.z - refZ) < math.abs(best.z - refZ)) then
                best = tr.HitPos
            end
        end
    end
    return best
end

local function applyWaypoint(ply, pos, label, source)
    local id = ply:UserID()
    if pos then
        waypoints[id] = { pos = pos, label = label, source = source }
    else
        waypoints[id] = nil
    end
    hook.Run("gmAdmin_WaypointChanged", ply, pos, label, source)
end

function GA.Map.SetWaypoint(ply, pos, label, source)
    if not IsValid(ply) or not ply:IsPlayer() then return false end
    source = tostring(source or "addon")
    if pos ~= nil then
        if not isvector(pos) then
            if not istable(pos) or not isnumber(pos.x) or not isnumber(pos.y) then
                error("GMADMIN.Map.SetWaypoint: pos must be a Vector or { x =, y =, z = }", 2)
            end
            pos = isnumber(pos.z) and Vector(pos.x, pos.y, pos.z) or findGround(pos.x, pos.y, ply:GetPos().z)
            if not pos then return false end
        end
        pos = Vector(pos)
    end
    if not GA.Map.Providers[source] then GA.Map.Register(source) end
    applyWaypoint(ply, pos, label, source)
    GA.QueueEvent({
        type = "gmAdminMap",
        netid = ply:UserID(),
        point = pos and { x = pos.x, y = pos.y, z = pos.z, label = label } or nil,
        source = source,
    })
    return true
end

function GA.Map.GetWaypoint(ply)
    local w = IsValid(ply) and waypoints[ply:UserID()]
    if not w then return nil end
    return w.pos, w.label, w.source
end

-- Waypoints set from the panel or a plugin
GA.EventHandlers.mapWaypoint = function(data)
    local ply = Player(tonumber(data.netid) or -1)
    if not IsValid(ply) then return end
    local p = data.point
    local pos = istable(p) and isnumber(p.x) and isnumber(p.y) and isnumber(p.z) and Vector(p.x, p.y, p.z) or nil
    local source = tostring(data.source or "panel")
    if not GA.Map.Providers[source] then GA.Map.Register(source) end
    applyWaypoint(ply, pos, istable(p) and p.label or nil, source)
end

hook.Add("PlayerDisconnected", "gmAdmin_MapCleanup", function(ply)
    waypoints[ply:UserID()] = nil
end)
