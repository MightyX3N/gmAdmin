# Permissions

Each admin gets a set of permissions, so you can for instance let a moderator see the console and kick players without letting them restart the server or run commands.
Permissions are stored in `admins.json` in the data folder and edited on the **Admins** page by the master admin, or anyone with `all_permissions` or `manage.admins`.

| Permission | What it allows |
| --- | --- |
| `all_permissions` | Everything. Also needed to install, remove and enable plugins and to use the setup and deployer pages. |
| `manage.admins` | Add, edit and remove admins. |
| `settings.view` | See the settings (without secrets like the Steam API key). |
| `settings.write` | Change settings, including *Settings > Game Server*. |
| `console.view` | See the live console. |
| `console.write` | Run console commands. |
| `control.server` | Start, stop and restart the server, schedule restarts, and **Update files** on the dashboard. |
| `announcement` | Send announcements (panel and in-game menu). |
| `commands.resources` | Enable, disable and delete addons, and manage the Workshop list. |
| `server.cfg.editor` | Read and edit `server.cfg` in the CFG editor. |
| `server.files.view` | Browse, open and download the server's files in the Files page. |
| `server.files.write` | Also upload, edit, create, rename, move, copy, compress, extract and delete files. This allows changing any Lua the server runs, so treat it like full control of the server. |
| `txadmin.log.view` | See gmAdmin's system logs. |
| `server.log.view` | See the server log (chat, deaths, `GMADMIN.Log`). |
| `players.remove_ids` | Remove identifiers from a player in the database. |
| `players.direct_message` | Send a direct message to a player. |
| `players.whitelist` | Approve players on the allowlist. |
| `players.warn` | Warn players. |
| `players.kick` | Kick players. |
| `players.ban` | Ban and unban players. |
| `players.freeze` | Freeze players (in-game menu). |
| `players.heal` | Heal yourself, a player or everyone (in-game menu). |
| `players.playermode` | Noclip and god mode for yourself (in-game menu). |
| `players.spectate` | Spectate a player (in-game menu). |
| `players.teleport` | Go to and bring players (in-game menu). |
| `players.troll` | Slay players (in-game menu). |
| `menu.clear_area` | Clean up the map (in-game menu). |
| `menu.vehicle`, `menu.viewids` | Not used by gmAdmin itself. Kept so gamemodes and plugins can check them, for example with `GMADMIN.AdminHasPerm(ply, "menu.vehicle")`. |

Plugins can protect their API routes with any of these (see [plugins.md](plugins.md)), and Lua code can check them with `GMADMIN.AdminHasPerm` (see [lua.md](lua.md)).

## Per server

With more than one server, an admin either has the same permissions on **every server**, or **only some servers**, each with its own permissions (set on the Admins page). The second kind only sees their servers, and is only an admin in game on those. *Manage Admins* and *View System Logs* are for gmAdmin as a whole, not one server. *All Permissions* means every server and managing gmAdmin itself (servers, nodes, the game library).

With hosting on, an account that makes a server gets every permission on that server.
