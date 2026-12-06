# Companion addon (Lua API)

gmAdmin copies its companion addon to `garrysmod/addons/gmadmin` every time it starts the server (so don't edit it there, your changes are overwritten). The addon:
- sends heartbeats so gmAdmin can restart a frozen server,
- reports players joining and leaving (the player list, history and Player Drops pages),
- checks bans and the allowlist when players connect,
- sends chat, deaths and custom log lines to the Server Log page,
- shows announcements, direct messages and restart notices as Garry's Mod notifications, and warnings as txAdmin's full screen warning,
- runs the in-game admin menu, a copy of txAdmin's (`!gmadmin`, `/gmadmin`, `!tx` or the `gmadmin` console command; `!tx <id or name>` opens that player's window directly),
- lets admins with `Manage Admins` add admins in-game, like the panel's Admins page: **Give Admin** in a player's window (their SteamID64 is filled in), or **Add Admin** on the menu's Main page (type the SteamID64). The account name starts as the player's Steam name and can be changed; the permissions are the panel's checkboxes. The panel checks the request, so nobody can give permissions they don't have themselves,
- takes map info (like waypoints) from gamemodes and addons that have a map, see [Map API](#map-api).

Everything is in the global table `GMADMIN`. Gamemodes and addons can use the functions and hooks below. Check that it exists first, since the server might run without gmAdmin:

```lua
if GMADMIN then GMADMIN.Log(ply, "bought a house") end
```


## Server functions

| Function | Description |
| --- | --- |
| `GMADMIN.Log(ply, message)` | Adds a line to the Server Log page. `ply` can be `nil` for lines not about a player. |
| `GMADMIN.SendPluginEvent(pluginId, data)` | Sends a table to a gmAdmin plugin (see [plugins.md](plugins.md)). |
| `GMADMIN.IsAdmin(ply)` | `true` if the player is logged in as a gmAdmin admin (matched by SteamID64). |
| `GMADMIN.AdminHasPerm(ply, perm)` | `true` if that admin has the permission (or `all_permissions`). See [permissions.md](permissions.md). |
| `GMADMIN.GetPlayerIds(ply)` | The player's identifiers in gmAdmin's format, like `{ "steam:7656119...", "ip:1.2.3.4" }`. |
| `GMADMIN.Notify(ply, text, isError)` | Shows a small notification to a player, in the gmAdmin style. |
| `GMADMIN.RegisterMenuAction(name, def)` | Adds an action the in-game menu (or your own menu code) can call. See below. |
| `GMADMIN.RunMenuAction(ply, name, args, callback)` | Runs a menu action for an admin with the same permission checks as the menu. `callback(ok, dataOrError)`. |
| `GMADMIN.Ready` | `true` once the addon has read its settings and is talking to gmAdmin. |


## Map API

gmAdmin has no map of its own. A gamemode or addon that has one (a GPS, a phone map, OpenRP's map) tells gmAdmin about it, and gmAdmin:
- shows **Teleport: Waypoint** in the menu (only once something has registered a map),
- shares the waypoints with the panel and plugins (`api.map`, see [plugins.md](plugins.md)), so other addons, games and plugins can use the same info.

| Function (server) | Description |
| --- | --- |
| `GMADMIN.Map.Register(name)` | Says this server has a map. Call it when your map loads; the Waypoint option shows up for admins. Setting a waypoint registers too. |
| `GMADMIN.Map.SetWaypoint(ply, pos, label, source)` | Sets the player's waypoint. `pos` is a `Vector`, or `{ x =, y = }` for maps that only know 2D positions (gmAdmin finds the ground there, nearest to the player's height). `nil` clears it. `source` names your addon. Returns `false` if there is no ground at that spot. |
| `GMADMIN.Map.GetWaypoint(ply)` | `pos, label, source`, or `nil`. |
| `GMADMIN.Map.IsEnabled()` | `true` once something registered a map. |

| Hook | Realm | Arguments | When |
| --- | --- | --- | --- |
| `gmAdmin_WaypointChanged` | server | `ply, pos, label, source` | A waypoint was set or cleared (`pos` is `nil`), by Lua, the panel or a plugin. Update your map with it. |

```lua
-- In your map addon
hook.Add("Initialize", "MyMap_gmAdmin", function()
    if GMADMIN and GMADMIN.Map then GMADMIN.Map.Register("MyMap") end
end)

-- When the player places a waypoint on your map
net.Receive("MyMap_SetWaypoint", function(_, ply)
    local x, y = net.ReadFloat(), net.ReadFloat()
    if GMADMIN and GMADMIN.Map then GMADMIN.Map.SetWaypoint(ply, { x = x, y = y }, "Marker", "MyMap") end
end)

-- Waypoints set by others (a plugin, another addon) show up on your map too
hook.Add("gmAdmin_WaypointChanged", "MyMap", function(ply, pos, label, source)
    if source ~= "MyMap" then MyMap.ShowWaypoint(ply, pos, label) end
end)
```

Waypoints are cleared when the player leaves or the server restarts.


## Client functions

| Function | Description |
| --- | --- |
| `GMADMIN.OpenMenu()` | Opens the admin menu (only for admins). |
| `GMADMIN.MenuRequest(action, args, callback)` | Calls a menu action on the server. `callback(ok, data)`. |
| `GMADMIN.AddMenuItem(item)` | Adds an item to the menu's Main page: `{ title = "...", label = "help text", perm = "...", icon = "...", run = function() end }`. `icon` is one of the Material Icons gmAdmin ships (see `ICON_ORDER` in `cl_ui.lua`). |
| `GMADMIN.OpenDialog(dialog)` | Opens the menu's input dialog: `{ title, description, placeholder, suggestions = {...}, onSubmit = function(text) end }`. The menu must be open. |
| `GMADMIN.Notice(text, kind)` | Shows a Garry's Mod notification with the usual sound. `kind` is `nil`, `"error"` or `"hint"`. |


## Hooks

| Hook | Realm | Arguments | When |
| --- | --- | --- | --- |
| `gmAdmin_Ready` | server | | The addon is set up and connected to gmAdmin. |
| `gmAdmin_Event` | server | `name, data` | Any event from gmAdmin (list below). |
| `gmAdmin_Event_<name>` | server | `data` | One specific event, like `gmAdmin_Event_playerBanned`. Plugin events are `gmAdmin_Event_plugin_<pluginid>_<name>`. |
| `gmAdmin_AdminAuth` | server | `ply, isAdmin, adminName, permissions` | A player was checked against the admin list. Useful for anti-cheats that should ignore admins. |


## Menu actions

The in-game menu talks to the server through named actions, and you can add your own. `perm` is checked before `run` is called, and only admins can call actions at all.

```lua
-- Server
GMADMIN.RegisterMenuAction("giveMoney", {
    perm = "players.heal", -- any gmAdmin permission, or nil for every admin
    run = function(admin, args)
        local target = Player(tonumber(args.userId) or 0)
        if not IsValid(target) then return false, "Player not found." end
        target:addMoney(tonumber(args.amount) or 0)
        GMADMIN.Log(admin, "gave $" .. args.amount .. " to " .. target:Nick())
        return true, { message = "Done." }
    end,
})

-- Slow work (HTTP, database): set async and call done(ok, data) when finished
GMADMIN.RegisterMenuAction("lookup", {
    perm = nil,
    async = true,
    run = function(admin, args, done)
        timer.Simple(1, function() done(true, { found = true }) end)
    end,
})
```

```lua
-- Client: an item on the menu's Main page that asks for an amount
GMADMIN.AddMenuItem({
    title = "Give Money",
    label = "Give money to the player you are looking at",
    perm = "players.heal",
    icon = "favorite",
    run = function()
        local target = LocalPlayer():GetEyeTrace().Entity
        if not IsValid(target) or not target:IsPlayer() then return GMADMIN.Notice("Look at a player first.", "error") end
        GMADMIN.OpenDialog({
            title = "Give Money",
            description = "How much money?",
            suggestions = { "100", "1000" },
            onSubmit = function(amount)
                GMADMIN.MenuRequest("giveMoney", { userId = target:UserID(), amount = tonumber(amount) }, function(ok, data)
                    GMADMIN.Notice(ok and data.message or data.error, not ok and "error" or nil)
                end)
            end,
        })
    end,
})
```


## Events

These arrive on the server through the `gmAdmin_Event` hooks. They have the same names and data as txAdmin's events, with Garry's Mod values:
player "net IDs" are UserIDs (`Player(netId)`), "licenses" are SteamID64s, and identifiers look like `steam:7656119...` and `ip:1.2.3.4`.
The addon already handles the ones marked ✓ (shows them in-game or kicks the player). Your hooks run as well.

| Event | Data | |
| --- | --- | --- |
| `announcement` | `author`, `message` | ✓ |
| `serverShuttingDown` | `delay` (ms until the server stops), `author`, `message` | ✓ |
| `scheduledRestart` | `secondsRemaining`, `translatedMessage`. Sent 30, 15, 10, 5, 4, 3, 2 and 1 minutes before. Good moment to save player data. | ✓ |
| `scheduledRestartSkipped` | `secondsRemaining`, `temporary`, `author` | |
| `playerKicked` | `target` (UserID, or `-1` for everyone), `author`, `reason`, `dropMessage` | ✓ |
| `playerWarned` | `author`, `reason`, `actionId`, `targetNetId` (or `nil` if offline), `targetIds`, `targetName` | ✓ |
| `playerBanned` | `author`, `reason`, `actionId`, `expiration` (timestamp or `false`), `durationInput`, `durationTranslated`, `targetNetId`, `targetIds`, `targetName`, `kickMessage` | ✓ |
| `playerDirectMessage` | `target`, `author`, `message` | ✓ |
| `actionRevoked` | `actionId`, `actionType`, `actionReason`, `actionAuthor`, `playerName`, `playerIds`, `revokedBy` | ✓ |
| `whitelistPlayer` | `action` (`added`/`removed`), `license`, `playerName`, `adminName` | ✓ |
| `whitelistPreApproval` | `action`, `identifier`, `playerName`, `adminName` | ✓ |
| `whitelistRequest` | `action` (`requested`/`approved`/`denied`/`deniedAll`), `playerName`, `requestId`, `license`, `adminName` | ✓ |
| `adminsUpdated` | list of UserIDs of the admins online | ✓ |
| `configChanged` | none | ✓ |
| `consoleCommand` | `author`, `channel`, `command` (something an admin ran in the live console) | |

Example, saving everyone a minute before a scheduled restart:
```lua
hook.Add("gmAdmin_Event_scheduledRestart", "SaveBeforeRestart", function(data)
    if data.secondsRemaining == 60 then
        for _, ply in ipairs(player.GetAll()) do MyGamemode.SavePlayer(ply) end
    end
end)
```


## How it connects

On every start gmAdmin writes `garrysmod/data/gmadmin/runtime.json` with the panel address and a token for that run. The addon reads it and calls the panel over local HTTP (that's why the server runs with `-allowlocalhttp`).
Events the other way go through files in `garrysmod/data/gmadmin/events/` and the `gmadmin_event` console command, because Source console lines are limited to about 512 characters. Don't run `gmadmin_event` yourself.
