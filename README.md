# gmAdmin

A web panel for game servers, made for **Garry's Mod** and built on [txAdmin](https://github.com/tabarra/txAdmin).
It installs servers for you, keeps them running, and gives you a live console, player management, bans, warnings, a Workshop manager and an in-game admin menu.

One gmAdmin runs as many servers as you like. Servers run inside gmAdmin's own container, or on **nodes** (machines running Wings, by the Pelican project) where each server has its own container with its own RAM and storage. Nodes run any game from a library of 261 (Pelican's eggs), with Plugins and Mods pages from Modrinth for Minecraft. Turn on **hosting** and other people can have accounts here with their own servers in a pool of resources, with an API and webhooks for shops. See [docs/hosting.md](docs/hosting.md).

## Features

- **Many servers, any game:** a server picker in the menu, nodes with Wings, a game library with popular games first, node settings (RAM, storage, CPU, reinstall). ([docs/hosting.md](docs/hosting.md))
- **Admins per server:** every server the same, or only some servers each with its own permissions.
- **Hosting:** accounts with pools of RAM, storage, CPU and ports, sign up, API keys and webhooks.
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

This starts gmAdmin and Wings on the same machine. Open `http://<your-server>:40120` and use the PIN from the log to create the master account (Steam login). Then either:
- **Servers → Nodes → Use this machine**, then **Add server → On a node** and pick any game, or
- follow the setup wizard for a Garry's Mod server inside gmAdmin: pick the **Garry's Mod (Sandbox)** or **OpenRP** recipe and gmAdmin installs everything.

Open these ports in your firewall: **40120/tcp** (panel) and the game ports (**27015/udp + 27015/tcp** for one Garry's Mod server, or the range you give the node).

Only want one Garry's Mod server, without Wings? Use `docker-compose.simple.yml` instead.

More: [docs/docker.md](docs/docker.md) and [docs/env-config.md](docs/env-config.md).

## Docs

- [Servers, nodes and hosting](docs/hosting.md)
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
