# gmAdmin

A web panel for **Garry's Mod** servers, built on [txAdmin](https://github.com/tabarra/txAdmin).
It installs the server for you, keeps it running, and gives you a live console, player management, bans, warnings, a Workshop manager and an in-game admin menu. Other games can be added with plugins.

gmAdmin runs in Docker: one container holds the panel and the game server.


## Hosting many servers: gmAdmin Hub

For hosting lots of servers (any game, not only Garry's Mod), for yourself or as a hosting company, there is the **gmAdmin Hub**: a server list, accounts with resource pools (RAM, storage, CPU, ports), nodes running Wings, a library of 261 games from Pelican's eggs, an API and webhooks for shops. Every server gets its own gmAdmin panel. One `docker compose up -d` runs the hub and the game servers on the same machine; more machines can be added later. See [docs/hub.md](docs/hub.md).

## Features

- **Recipes:** set up a server in a few clicks. Recipes can install apps with SteamCMD, mount other games' content (like CS:S), download from GitHub and add Workshop items. ([docs/recipe.md](docs/recipe.md))
- **Server control:** start, stop and restart, scheduled restarts, automatic restart on crash or freeze, resource usage on the dashboard.
- **Live console** with command history and search.
- **Players:** player list, history, notes, kicks, warnings (shown in-game until the player acknowledges them), bans (by SteamID, with expiry) and an allowlist.
- **Steam login** for admins, with a backup password. Admins get fine-grained permissions.
- **Workshop:** add items or whole collections. They're either downloaded and extracted straight into `addons` (kept up to date on every start), or sent the normal Workshop way with `host_workshop_collection`, or both. Players can be made to download them on join.
- **Addons page:** enable, disable or delete anything in `garrysmod/addons`.
- **Files:** a file manager for the server folder: browse, edit with syntax highlighting, upload files and folders (drag and drop, big files in chunks), download files or folders as zip, rename, move, copy, compress and extract zip/tar archives. It can't reach anything outside the server folder, symlinks included.
- **In-game menu** (`!gmadmin`): players, goto/bring, freeze, heal, slay, noclip, god, spectate, cleanup, warn/kick/ban, announcements.
- **Server log:** chat, deaths and anything gamemodes log with `GMADMIN.Log`.
- **Plugins:** add panel pages, API routes, recipe steps, Lua addons and even other games. There's a verified plugin list (OpenRP is the first). ([docs/plugins.md](docs/plugins.md))
- Discord bot, CFG editor, admin logs and the rest of txAdmin's features.

## Quick start

You need Docker with Compose.

```bash
mkdir gmadmin && cd gmadmin
curl -O https://raw.githubusercontent.com/MightyX3N/gmAdmin/main/docker-compose.yml
docker compose up -d
docker compose logs -f
```

Open `http://<your-server>:40120`, use the PIN from the log to create the master account (Steam login), then follow the setup wizard. Pick the **Garry's Mod (Sandbox)** or **OpenRP** recipe and gmAdmin installs everything.

Open these ports in your firewall: **40120/tcp** (panel) and **27015/udp + 27015/tcp** (game server).

More: [docs/docker.md](docs/docker.md) and [docs/env-config.md](docs/env-config.md).

## Docs

- [Docker](docs/docker.md)
- [Recipes](docs/recipe.md)
- [Plugins](docs/plugins.md)
- [Companion addon Lua API](docs/lua.md)
- [Environment variables](docs/env-config.md)
- [Permissions](docs/permissions.md)
- [Logs](docs/logs.md)
- [Translations](docs/translation.md)
- [Development](docs/development.md)

## How it works

- gmAdmin starts `srcds_run` itself (inside a pseudo-terminal, so the live console works) and checks it's alive by querying it over the Steam query protocol.
- On every start, gmAdmin copies its companion addon to `garrysmod/addons/gmadmin`. The addon sends heartbeats, player joins and leaves, logs and admin menu calls to the panel over local HTTP. It also runs gmAdmin's ban and allowlist checks when a player connects. That's why the server is started with `-allowlocalhttp`.
- Players are identified by their SteamID64 (`steam:7656...`) and IP.

## Credits and licence

gmAdmin is a fork of [txAdmin](https://github.com/tabarra/txAdmin) by André Tabarra and contributors, and is released under the same [MIT licence](LICENSE).
gmAdmin isn't made by or affiliated with Facepunch Studios, Valve or Cfx.re.
