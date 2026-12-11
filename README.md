# gmAdmin

A web panel for game servers, made for **Garry's Mod** and built on [txAdmin](https://github.com/tabarra/txAdmin), that is also your **home server**.
It installs servers for you, keeps them running, and gives you a live console, player management, bans, warnings, a Workshop manager and an in-game admin menu. Next to them it runs apps like Jellyfin, Nextcloud and Immich, with network folders for the big files: a NAS-like home server and a game server panel in one.

One gmAdmin runs as many servers as you like, each in its own container with its own RAM and storage. Wings (by the Pelican project) is built in, so the machine gmAdmin runs on is a node from the start, and more machines can be added as nodes. Servers can be any game from a library of 261 (Pelican's eggs), with Plugins and Mods pages from Modrinth for Minecraft. Turn on **hosting** and other people can have accounts here with their own servers in a pool of resources, with an API and webhooks for shops. See [docs/hosting.md](docs/hosting.md).

## Features

- **Apps and your home server:** hundreds of apps from the Runtipi and CasaOS stores in one click, or any `docker-compose.yml`, run as written (taken ports get a free one before Install, and kept ones can be added again). Ready-made setups like Jellyfin with your media: Films, Series and Music made in a network folder and Jellyfin set up with them. Network folders (SMB shares on a NAS, a PC or a server, found on your network by themselves and connected before apps start at boot) for the big files, picked with a folder picker. Nightly backups to the NAS you can put back, updates you can undo (and that go back by themselves when the new version doesn't start), your own apps kept in the Library, apps with their own address on your local network, the GPU for transcoding. Moving from ZeroOS takes your apps over where they are. ([docs/apps.md](docs/apps.md))
- **Sharing online:** apps and game servers reachable from anywhere through playit.gg (no router setup), port forwarding your router does by itself (UPnP / NAT-PMP), or a web address with HTTPS. Any port can be shared, game servers included. The host picks which of these ways each machine offers.
- **Assistant:** an AI in the panel (Claude, OpenAI, OpenRouter, or Ollama on your own machine, installed for you with the model that works best on it) that answers questions about gmAdmin and your server, and offers changes you make with one click. The host decides who may use it and what it costs.
- **Updates from the panel:** Check for updates shows what's new and updates gmAdmin with one click (apps and game servers keep running).
- **Command line:** `sudo gmadmin status`, `doctor`, `update` (with automatic going back), `revert`, `reset-password`, `apps`.
- **Many servers, any game:** a server picker in the menu, a game library with popular games first, each game's own settings on the server's Settings page, resources, reinstall. ([docs/hosting.md](docs/hosting.md))
- **Nodes:** more machines join with one command. Each node measures what the machine uses on its own and keeps that free; nodes are put in groups, and a whole node can be given to one account.
- **Admins per server:** every server the same, or only some servers each with its own permissions. The host sees every account's servers and apps on the Overview, and can open, start and stop them.
- **Hosting:** accounts with pools of RAM, storage, CPU and ports, sign up (also with Steam), API keys and webhooks. Each account's editor sets its pool (a tier, or its own size), its node classes and its email (and whether it's checked). Each account has its own folders on every machine, so apps of different accounts never share files. Accounts' Support link and error messages point to your own support, not gmAdmin's GitHub.
- **Pricing and payments:** one pool per account: an upgrade path of tiers (Free, then bigger ones, with prices per hour, day, week, month or year, time limits, locked or not) or a price per unit (GB of RAM, storage, CPU, servers, ports). Node classes (like Basic and Premium) accounts buy access to, with **Move to Premium nodes** on each server and app (Wings moves a server's files from node to node). Payments, credits, invoices and renewals are in [Paymenter](https://paymenter.org), installed with one button and connected: gmAdmin's look, Sign in with gmAdmin, products kept in step with Pricing, and a Ko-fi extension. Sharing servers with other accounts. ([docs/hosting.md](docs/hosting.md#pricing-one-pool-per-account-payments-and-node-classes))
- **Website pages:** public pages for visitors (a home page, prices, the games you offer), made with a simple editor, HTML or BBCode.
- **Recipes:** a game set up a certain way (OpenRP, Sandbox, or your own for any game), in one click. Recipes set the game's settings and run steps after its install: downloads from GitHub, files, SteamCMD apps, mounted content (like CS:S) and Workshop items. They can give a server or app the host's **shared folders** (a modpack, maps, media), read-only or read and write, folders of its own, and temporary folders emptied every start, and be only for some tiers. ([docs/recipe.md](docs/recipe.md))
- **Server control:** start, stop and restart, scheduled restarts, automatic restart on crash or freeze, resource usage on the dashboard.
- **Live console** with command history and search.
- **Address:** how players and visitors reach each server and app (local network, playit.gg, port forwarding, HTTPS for apps), its ports (change them, add extra ones), and a name on your domains (DNS made through Cloudflare) or the owner's own domain.
- **Players:** player list, history, notes, kicks, warnings (shown in-game until the player acknowledges them), bans (by SteamID, with expiry), an allowlist and admins inside the game (by SteamID, with a level).
- **Steam and Discord login** for admins, with a backup password. Admins get fine-grained permissions.
- **Workshop:** browse and search the Workshop in the panel (no Steam key needed), add items or whole collections. They're either downloaded and extracted straight into `addons` (kept up to date on every start), or sent the normal Workshop way with `host_workshop_collection`, or both. For each item, the server's admin decides whether players download it on join (Steam's type for the item is shown as a hint). The host can make addons mandatory for Garry's Mod servers: Workshop items or an addon from a link.
- **Addons page:** enable, disable or delete anything in `garrysmod/addons`.
- **Files:** a file manager for the server folder: browse, edit with syntax highlighting, upload files and folders (drag and drop, big files in chunks), download files or folders as zip, rename, move, copy, compress and extract zip/tar archives. It can't reach anything outside the server folder, symlinks included.
- **In-game menu** (`!gmadmin`): players, goto/bring, freeze, heal, slay, noclip, god, spectate, cleanup, warn/kick/ban, announcements.
- **Server log:** chat, deaths and anything gamemodes log with `GMADMIN.Log`.
- **Extensions** (plugins): installed once in the Host area, they work on every server (or only servers of chosen games). They add panel pages, API routes, recipe steps, Lua addons and even other games. There's a verified list (OpenRP is the first). ([docs/plugins.md](docs/plugins.md))
- A History page per server (everything admins did, also with the assistant), a Discord status bot per server, CFG editor, admin logs and the rest of txAdmin's features.

## Quick start

On a fresh Debian or Ubuntu machine (64-bit), one command:

```bash
curl -fsSL https://mightyx3n.github.io/gmAdmin/install.sh | sudo bash
```

It installs Docker if it isn't there, installs gmAdmin's agent (apps, network folders, playit.gg) as a system service, starts gmAdmin from `/opt/gmadmin` and prints the address to open. You can read [`install.sh`](install.sh) first. The same by hand, on any Linux with Docker and Compose (for apps, click **Install the agent** in the panel afterwards: gmAdmin installs it through Docker):

```bash
mkdir gmadmin && cd gmadmin
curl -O https://raw.githubusercontent.com/MightyX3N/gmAdmin/main/docker-compose.yml
docker compose up -d
```

Open `http://<your-server>:40120` and make your owner account within 15 minutes (missed it? restart gmAdmin: `sudo gmadmin restart`, or `docker compose restart`). gmAdmin makes this machine its first node by itself. More machines join with one command from **Host area → Nodes → Add a machine**.

Open **40120/tcp** (panel) in your firewall, plus the ports of your servers: each server's Node settings page says which (TCP and UDP).

More: [docs/docker.md](docs/docker.md) and [docs/env-config.md](docs/env-config.md).

## Docs

The docs are also on the website: [mightyx3n.github.io/gmAdmin](https://mightyx3n.github.io/gmAdmin/docs/).

- [gmAdmin for AI](docs/ai.md): one guide to how gmAdmin works and how to make things for it, for AI assistants and people. Coding AIs start at [AGENTS.md](AGENTS.md); there's also a skill in [skills/gmadmin](skills/gmadmin/SKILL.md).
- [Servers, nodes, hosting, pricing and credits](docs/hosting.md)
- [Apps and your home server: network folders, backups, addresses, sharing online, moving from ZeroOS, the command line](docs/apps.md)
- [Docker](docs/docker.md)
- [Recipes](docs/recipe.md)
- [Extensions (plugins)](docs/plugins.md)
- [Companion addon Lua API](docs/lua.md)
- [Environment variables](docs/env-config.md)
- [Permissions](docs/permissions.md)
- [Logs](docs/logs.md)
- [Translations](docs/translation.md)
- [Development](docs/development.md)

## How it works

- Every server is a container on a node (Wings). gmAdmin starts it with its own start command (for Garry's Mod, `srcds_run` with gmAdmin's settings), follows its console and checks it's alive (for Garry's Mod over the Steam query protocol).
- On every start, gmAdmin copies its companion addon to `garrysmod/addons/gmadmin`. The addon sends heartbeats, player joins and leaves, logs and admin menu calls to the panel over local HTTP. It also runs gmAdmin's ban and allowlist checks when a player connects. That's why the server is started with `-allowlocalhttp`.
- Players are identified by their SteamID64 (`steam:7656...`) and IP.
- Apps are run by gmAdmin's agent (`agent/`, Go), a system service on each machine: Docker Compose apps as written, network folders, backups, the local network addresses, playit.gg and the router. gmAdmin talks to it over its API with a key.

## Credits and licence

gmAdmin is a fork of [txAdmin](https://github.com/tabarra/txAdmin) by André Tabarra and contributors, and is released under the same [MIT licence](LICENSE).
The agent (`agent/`) started as ZeroOS, by the same author. It uses [Caddy](https://caddyserver.com) (Apache-2.0) for web addresses with HTTPS and playit.gg's own agent for tunnels; the assistant talks to AI providers with Anthropic's and OpenAI's official libraries ([@anthropic-ai/sdk](https://github.com/anthropics/anthropic-sdk-typescript), [openai](https://github.com/openai/openai-node), both Apache-2.0); apps come from the [Runtipi](https://github.com/runtipi/runtipi-appstore) and [CasaOS](https://github.com/IceWhaleTech/CasaOS-AppStore) app stores.
gmAdmin isn't made by or affiliated with Facepunch Studios, Valve or Cfx.re.
