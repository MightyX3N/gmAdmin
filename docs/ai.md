# gmAdmin for AI

This file is written for AI assistants (and people who like a single overview). It explains how gmAdmin works, how to make things for it (recipes, extensions, game support, Lua, website pages), and how to work on gmAdmin's own code. The other files in `docs/` have the full details; this one ties them together and says where to look.

The skill in [`skills/gmadmin/SKILL.md`](../skills/gmadmin/SKILL.md) is the short version: when to use what, and the checks to do before calling something done.

- [Part 1: what gmAdmin is](#part-1-what-gmadmin-is)
- [Part 2: using and extending gmAdmin](#part-2-using-and-extending-gmadmin)
- [Part 3: working on gmAdmin's code](#part-3-working-on-gmadmins-code)


## Part 1: what gmAdmin is

gmAdmin is a web panel for game servers and a home server (apps, network folders for the big files). It started as a fork of [txAdmin](https://github.com/tabarra/txAdmin) (the FiveM panel, MIT) and grew into a multi-game panel:

- **Servers.** Every game server is a Docker container on a **node**, run by [Wings](https://github.com/pelican/wings) (Pelican, MIT). Wings is built into the gmAdmin image, so the machine gmAdmin runs on is always the first node. More machines join with one command.
- **Games** come from Pterodactyl/Pelican **eggs** (JSON/YAML files describing an image, a start command, variables and an install script). gmAdmin ships a library of hundreds. Garry's Mod has more built in (an in-game admin menu, the Workshop, addons, a Lua API).
- **gmAdmin runs each server itself**, the txAdmin way: its own console, start/stop/restart, crash detection, scheduled restarts, players, bans, an allowlist, history, admins. Wings only hosts the container.
- **Apps.** Docker Compose apps (Runtipi and CasaOS stores, or a compose file) are run by **gmAdmin's agent** (`agent/`, Go, started as ZeroOS), a system service on each machine: it runs the compose files as written, mounts network folders (SMB shares, found on the network by themselves) before Docker starts apps at boot, backs apps up, updates them with undo, gives them their own home-network address, makes playit.gg tunnels, asks the router to forward ports, and runs Caddy for web addresses with HTTPS. Apps have their own pages (`/app/<id>/...`). See [apps.md](apps.md).
- **Hosting other people (optional):** accounts with one pool each (an upgrade path of tiers, or bought per unit, paid with credits), node classes, free servers, sharing between accounts, payment extensions (Ko-fi), a public website with pages, sign-up. The **host** (admins with `all_permissions`) runs the **Host area**; accounts see their own servers.
- **Extensions** (plugins) add features to gmAdmin itself. **Recipes** make a game set up a certain way. Both can come from the community.

Words used in the panel and in these docs:

| Word | Meaning |
| --- | --- |
| Host | Whoever runs this gmAdmin: admins with all permissions. The Host area is theirs. |
| Account | Someone who logs in. An account can own servers (with hosting on) and be an admin on servers. |
| Node | A machine running Wings. Nodes are in **node classes** (node groups, like Basic and Premium); a server goes on a class its owner has. |
| Game | A game in the library, from an egg. |
| Recipe | A game set up a certain way: its settings plus steps after its install (YAML). |
| Extension | A plugin: JavaScript running inside gmAdmin, with pages, API routes, recipe steps, Lua addons, other games. |
| Server | One game server (a container on a node), with its own gmAdmin modules. |
| App | A Docker Compose app run by the agent on a node. Not a server: no console or players, its own pages and permissions (`app.open`, `app.power`, `app.logs`, `app.files`, `app.settings`, `app.backups`). |
| Agent | `gmadmin-agent`, on each machine next to Docker: apps, network folders, backups, playit.gg, the router. gmAdmin talks to it with a key. |
| Pool | What all of an account's servers and apps share (RAM, storage, CPU, ports, how many). It is a **tier** of the upgrade path (rows of `plans`), a size bought **per unit**, or its own size from the host. What an account pays for it is one row of `subscriptions`. |
| Node class | A node group with a price: accounts buy access (`class_access`) and move servers and apps to its nodes. Without a price it's included. |
| Credits | What prices in Pricing are in. They are kept in **Paymenter** (the billing system gmAdmin installs and connects, Host area → Payments): credits = money × the rate. gmAdmin keeps none itself. |

### The parts

```
browser ──► gmAdmin (Node.js, one process)
              ├─ panel (React) served from the same port (40120)
              ├─ core: shared modules (hosting database, game adapters, web server, ...)
              ├─ per server: its own runner, monitor, player list, config, database, plugins ...
              ├─ Wings API (HTTP) ──► Wings on each node ──► Docker ──► game server containers
              └─ agent API (HTTP, Bearer key) ──► gmadmin-agent on each machine ──► Docker Compose ──► apps
                                                     (+ network folder mounts, playit agent, Caddy, the router)
```

- **One gmAdmin process serves every server.** Code runs "for a server" inside an `AsyncLocalStorage` context (`core/lib/serverContext.ts`). `txCore.fxRunner`, `txConfig` and the other per-server modules resolve to the current server's own instance. The panel sends the server it looks at in the `X-GmAdmin-Server` header (or `?server=<id>`).
- **Per-server modules** (`core/txAdmin.ts`, `PER_SERVER_MODULES`): ConfigStore, Database, FxRunner (starts the process), FxMonitor (health, restarts), FxPlayerlist, Logger, Metrics, CacheStore, Workshop, PluginManager, DiscordBot.
- **Shared modules:** GameAdapters, Hosting (nodes, games, accounts, servers' hosting data in SQLite: `core/modules/Hosting/db.ts`), WebServer, AdminStore (accounts and permissions, `admins.json`).
- **Game adapters** (`core/modules/GameAdapters`) say how a game runs: `gmod` (Garry's Mod, full support) and `egg` (any other egg). An adapter declares settings, how to check the server is up, how to stop it, how to send commands. See [GameAdapter type](../core/modules/GameAdapters/types.ts).
- **Hosted servers** (on a node) use the egg's own start command. The adapter can add variables and arguments (`eggStartup` hooks); for Garry's Mod gmAdmin fills `SRCDS_MAP`, `GAMEMODE`... from its settings and adds `-allowlocalhttp +sv_hibernate_think 1`.

### What happens when a server starts

1. `FxRunner.spawnServer` asks the adapter (`checkConfig`, `beforeSpawn`): the Garry's Mod adapter copies the companion addon into `garrysmod/addons/gmadmin`, mandatory plugins are put in place, extension Lua addons are synced.
2. For a hosted server, `core/modules/Hosting/runner.ts` merges the egg variables, syncs the port from the node's allocation and asks Wings to start the container (`WingsProcess`). Wings streams the console back.
3. `FxMonitor` watches it: a heartbeat from the companion addon (Garry's Mod), or a query/console line ("Done (12.3s)!" for Minecraft, from the egg's `config.startup.done`), or the adapter's `bootTimeout`. A server that stops right after starting 3 times in a row is held (not restarted) until someone starts it; a game whose egg has the `eula` feature waits for "Accept EULA".
4. Player lists come from a **player source** per game (built in for Garry's Mod; a file, a console command, an HTTP address or the query protocol for others). See `core/modules/Hosting/playerSources.ts`.

### Where things are (in the image)

| What | Where |
| --- | --- |
| gmAdmin's data (admins, settings, databases, logs) | `/data` (the `./data` folder next to `docker-compose.yml`) |
| Hosting database (nodes, games, servers, recipes, pages, tiers, pools) | `/data/default/data/hosting.sqlite` |
| Each server's own profile (config, players database) | `/data/default/servers/<id>/` (the first server: `/data/default/`) |
| Extensions (for all servers) | `/data/default/plugins/<id>/` |
| Server files on a node | `/var/lib/pelican/volumes/<uuid>/` on that machine |
| Wings config of the first node | `/data/wings/config.yml` |
| Wings config of a joined node | `/etc/pelican/config.yml` on that machine |
| Installed with `install.sh` | `/opt/gmadmin` (`docker-compose.yml`, `data/`, `versions/` kept by updates), the `gmadmin` command |
| The agent | `/usr/local/bin/gmadmin-agent` (`gmadmin-agent.service`), its key `/etc/gmadmin/agent.token` |
| Apps' data, the agent's database | `/var/lib/gmadmin` (`apps/<id>/`, `agent.db`); network folders in `/mnt/gmadmin/<share>` |
| gmAdmin's list of apps (owner, admins) | `apps`, `app_admins`, `app_store` in `hosting.sqlite` |


## Part 2: using and extending gmAdmin

### Setting up a server for someone (step by step)

Use this when helping a person do something in the panel (this is also what gmAdmin's assistant does).

1. **Add server** (top bar): search the game, or pick a **Ready-made** recipe. Then (accounts) the node class, or (the host) the node, the resources, and the game's own settings. Accounts' servers come out of their pool, shown on top.
2. The server installs (its console shows the install). It starts by itself when "Start it when the install finished" is ticked.
3. Minecraft asks for its **EULA** once: the Console shows a card with "Accept and start".
4. **Players join** on the address in the server header (`IP:port`). The ports must be open in the firewall/router (TCP and UDP), or reached through playit.gg.
5. **Admins:** the server's **Admins** page adds another account as an admin of that server with chosen permissions. Game-side permissions (ULX on Garry's Mod, LuckPerms on Minecraft) are set in the game itself; gmAdmin's in-game menu on Garry's Mod uses gmAdmin's own permissions.
6. **Allowlist / Bans:** the server's pages; for Minecraft they edit `whitelist.json`/`banned-players.json` (stopped) or send `whitelist add`/`ban` (running).
7. **Settings:** the game's own settings (the egg's variables, like Minecraft version or Garry's Mod map), resources, restarts, reinstall, delete.
8. **Plugins/mods** (Minecraft: Paper, Fabric, Forge...): the server's Plugins page searches Modrinth. **Workshop & addons** (Garry's Mod): browse and subscribe.

Permissions gmAdmin knows are listed in [permissions.md](permissions.md). The host can give an account all permissions (`all_permissions`), which makes it a host.

### Making a recipe

A recipe is YAML: the game (a library file), the game's settings, and steps run in the install container after the game's own install. Full reference: [recipe.md](recipe.md).

```yaml
$engine: 4
name: Paper with essentials
description: Minecraft Paper with EssentialsX.
game: minecraft/java/paper/egg-paper.yaml     # a file in the game library (Host area → Library shows them)
variables:
  MINECRAFT_VERSION: latest
tasks:
  - action: download_file
    url: https://github.com/EssentialsX/Essentials/releases/download/2.20.1/EssentialsX-2.20.1.jar
    path: plugins/EssentialsX.jar
  - action: write_file
    file: server.properties
    data: |
      motd=Welcome to {{serverName}}
```

Rules that trip people up:
- `write_file` takes `file:` and `data:`. `download_file` takes `url:` and `path:`. `download_github` takes `src:` (`owner/repo`) and `dest:`. Paths are inside the server folder; `..` is refused.
- `{{serverName}}` and `{{VARIABLE}}` (any egg variable) are replaced.
- Add it in **Host area → Recipes** (Write a recipe, Upload a file, Add from a link). gmAdmin checks the game exists and every step is valid before saving.
- Test it: Add server → Ready-made → your recipe, and check the files on the server's Files page.

### Making an extension

(Payments are Paymenter's: a new way to pay is a Paymenter gateway extension, and gmAdmin's own Paymenter extensions (the connection, and Ko-fi) are in `recipes/files/paymenter/extensions`. A gmAdmin extension can still add credits with `api.payments.addCredits`, see [plugins.md › Payment extensions](plugins.md#payment-extensions).)

An extension is a folder (or a `.zip` of one) with `plugin.json` and a JavaScript entry. Installed once in **Host area → Extensions** (Upload, Get extensions, or a link), it runs on every server (or only servers of `games`). Full reference: [plugins.md](plugins.md). Working example: [`examples/plugins/hello-world`](../examples/plugins/hello-world).

```json
{
    "id": "hello-world",
    "name": "Hello World",
    "version": "1.0.0",
    "description": "Example gmAdmin plugin.",
    "main": "index.js",
    "pages": [{ "id": "hello", "title": "Hello World", "path": "web/index.html" }],
    "gmodAddon": "gmod",
    "games": ["gmod"]
}
```

```js
// index.js (CommonJS)
exports.register = (api) => {
    api.registerRoute('GET', 'status', () => ({ online: api.isServerOnline(), players: api.getPlayers().length }));
    api.registerRecipeTask('greet', {
        validate: (o) => typeof o.name === 'string',
        script: (o) => `echo "Hello, ${o.name}!" > /mnt/server/hello.txt`,   // shell run in the install container
    });
    api.onServerEvent((data) => api.log(`From Lua: ${JSON.stringify(data)}`));
};
```

Rules:
- `id`: 2–32 lowercase letters, numbers, `-`, `_`; the folder name is the id.
- Pages are shown in an iframe at `/plugins/<id>/page/<path>`; they call their routes at `/plugins/<id>/api/<route>`, sending `window.gmAdmin.csrfToken` as `X-TxAdmin-CsrfToken` (see plugins.md).
- Recipe steps return **shell** (`script(options, vars)`), not a function that runs in Node: they run on the node, in the server's install container, with the server folder at `/mnt/server`.
- Each server runs its own copy of the extension, with its own data folder (`api.plugin.dataPath`).
- An extension has full access to gmAdmin. That's why non-verified ones need the "I trust whoever made it" tick.

### Adding support for a game

Most games need nothing: any Pterodactyl/Pelican egg works through the `egg` adapter. To add one, **Host area → Library** (import from the library, or upload an egg). Things the egg can declare that gmAdmin uses:
- `config.startup.done`: the console line meaning "started" (else the boot timeout).
- `config.stop`: the stop command (`^C` for a signal).
- `features: ["eula"]`: Minecraft-style EULA handling.
- variables with `user_viewable`/`user_editable`: shown on the server's Settings → Game.

For a game that needs more (an in-game menu, its own health check), write a **game adapter** in an extension (`api.registerGameAdapter`), following `core/modules/GameAdapters/egg` and `gmod`. The host can also set per game, in **Host area → Library → the game**: where players, the allowlist and bans come from (player sources), and mandatory plugins every server of that game gets.

### Lua (Garry's Mod)

The companion addon (`gmod/gmadmin`) gives Lua a `GMADMIN` table: logging to gmAdmin's server log, menu actions, events from extensions, the map API. Full reference: [lua.md](lua.md).

```lua
-- server side
GMADMIN.Log(ply, "started a bank robbery")          -- a line on the Server Log page (ply can be nil)
GMADMIN.SendPluginEvent("hello-world", { kind = "robbery", by = ply:SteamID64() })
-- from the extension's api.sendServerEvent("announce", {...}); characters other than letters, numbers and _ become _
hook.Add("gmAdmin_Event_plugin_hello_world_announce", "MyAddon", function(data)
    PrintMessage(HUD_PRINTTALK, data.message)
end)
```

To test Lua without a real game server, run it with stubbed Garry's Mod functions (a "fake GMod" in plain Lua) rather than a real client.

### Website pages

**Host area → Website pages**: public pages anyone can open without logging in. Written in a simple editor (blocks), HTML, or BBCode. Blocks that fill themselves: Plans & pricing (`<gm-plans></gm-plans>`, `[plans]`: the tiers or prices per unit, and node classes), Game list (`<gm-games></gm-games>`, `[games]`). `/` is the Home page for visitors and the panel once logged in (`/?site` shows the site to someone logged in). Addresses gmAdmin uses itself (`/server`, `/host`, `/login`, `/join`...) can't be pages.

### Apps, network folders and sharing online

Full guide: [apps.md](apps.md). Where it is:
- **Add server → Apps**: pick an app, its network folders (the host), how it is reached, its node class (accounts). Ports already used show before Install with a free one filled in (only that number changes in the compose file: `agent/internal/apps/ports.go`). **Ready-made** has app recipes (`app:` recipes, like Jellyfin with your media: folders made in a picked network folder, Jellyfin's first-time setup through its API: `core/modules/Hosting/appRecipes.ts`); the host's own apps (pasted compose files in the Library, table `own_apps`) are listed by name with the stores' apps. Accounts see recipes of store apps the host turned on for them, and own apps with `for_accounts`.
- An app's pages: Dashboard, Logs, Files, Address, Backups & updates, Admins, Settings.
- Host: **Library → Apps** (which store apps accounts can add, Paste a docker-compose.yml: only added to the Library with `POST /gmadmin/own-apps`, nothing installed; Your own apps, Import from ZeroOS), **Network folders** (found on the network by themselves, backups of apps, the disk), **Sharing online** (playit.gg, what is shared, share any port or game server, port forwarding).
- Command line on the machine: `sudo gmadmin status|doctor|update|revert|reset-password <name>|apps`.
- Code: `agent/` (Go: `internal/apps` the engine, `internal/server` its API, `internal/storage` network folders (SMB discovery: port 445, NetBIOS names), `internal/playit`), `core/modules/Hosting/agent.ts` (talking to it), `apps.ts` (gmAdmin's apps: owners, permissions, accounts' own folders: `splitAccountApps`), `moving.ts` (moving servers and apps between node classes), `core/routes/gmadmin/apps.ts` and `homeServer.ts` (the panel's routes; `appDatabasePages` passes the Database tab on to the agent's `agent/internal/apps/database.go`, which runs Adminer), `panel/src/pages/apps/`, `core/cli.ts` + `scripts/gmadmin` (the command line).

### Pools, pricing, node classes, payments (Paymenter), free servers, sharing

How it works is in [hosting.md › Pricing](hosting.md#pricing-one-pool-per-account-payments-and-node-classes). Where it is:
- Host: **Host area → Pricing** (how accounts pay: an upgrade path or per unit; tiers; node classes), **Payments** (Install Paymenter, its state, ways to pay read from it, products in step with Pricing, the Ko-fi webhook address, Stop using Paymenter), **Free servers** (the first tier: email check, removing idle servers, how time limits count), the account editor's Billing tab (credits in Paymenter) and the account editor (its tier or own size, node classes given).
- Accounts: the credits button in the top bar and the account menu → **Credits & billing** (a short page: the pool with Upgrade, other pools, credits with Add credits, Invoices, What renews; all buying is on the billing site, signed in with gmAdmin by itself) and **Shared with others**. **Add server** shows the pool and asks nothing about paying.
- A server of an account on a **locked** tier only has Dashboard, Players, Allowlist, Bans and Admins for its owner.
- An app counts as one of the pool's servers and apps, always running; its RAM/CPU are Docker limits set by the agent (`PUT /api/apps/<id>/limits`).
- **Moving** (`moving.ts`): a server: Wings' transfer (`POST /api/servers/<uuid>/transfer` on the old node with a JWT signed with the new node's token, `scope: transfer`; the new node fetches its config from `/api/remote/servers/<uuid>` (allowed while `servers.move_to` is that node, with the ports kept for it there) and reports `/transfer/success|failure`; then the old node deletes it). A move to gmAdmin's own machine goes through `POST /api/gmadmin/wings-transfer` (`localTransferMw`, streamed to the local Wings). An app: the old agent's `POST /api/apps/<id>/export` (a .tar.gz: `move.json`, recipe, data, its local folders) piped into the new agent's `POST /api/apps/import`. `servers.move_state` / `apps.move_state` hold the progress for the panel (`MoveCard.tsx`).
- Code: `core/modules/Hosting/pools.ts` (pricing, tiers, an account's pool `poolOf`/`withPool`, node classes, buying, the pools' minute), `billing.ts` (time limits, free servers' settings, the minute tick), `paymenter.ts` (installing and connecting Paymenter, `pmCall` to its extension (`POST <site>/gmadmin/api`, HMAC-signed), balances, `syncProducts`, `billingEvent` for what Paymenter says was paid, changed, not paid or ended), `shares.ts`, `payments.ts` (the API extensions get, sent on to Paymenter), `email.ts`, `sitePlans.ts` (the website block), `routes/billingAdmin.ts`; `core/routes/gmadmin/billing.ts` for accounts. Paymenter's side (`recipes/files/paymenter`): the compose file, `setup.php` (first settings, admin, server row), `extensions/Servers/GmAdmin` (Sign in with gmAdmin through gmAdmin's OIDC and `AutoSignIn` sending everyone there except `/login?local`; the API gmAdmin calls; `Sync` making products from Pricing; the one-page checkout `/gmadmin/buy?what=`; a credit history), `extensions/Others/Kofi`, and the `gmadmin` theme (built with the compose file's `asset-builder` service). `checkCanStart` checks the pool and asks `checkPoolStart` (paid, time left, node class).

### More pools, transfers, host servers, roles, sign-in, WordPress

- **Extra pools** (`core/modules/Hosting/extraPools.ts`, table `pools`: kinds test / given / received): servers and apps have `pool_id` (NULL: the account's own pool), `main_memory/main_disk/main_cpu` (one moved into a test pool keeps its place in the own pool) and `host_owned`. `getPoolUsage(userId, …, poolId)` counts one pool. `extraPoolsTick` (from `billingTick`) renews, warns and ends them. Routes: `core/routes/gmadmin/pools.ts` (accounts), `core/modules/Hosting/routes/poolsAdmin.ts` (host and application API). **Transfers**: `transfers.ts` (`startTransfer`, `acceptTransfer`, `handOver`).
- **Host servers** (`hostServers.ts`): `host_owned` items, in no pool; `usedBy()` says which gmAdmin part uses one (setting `billing_app`, the assistant's Ollama) and `checkDelete` refuses those / asks for the name. Panel: `panel/src/pages/host/HostServersPage.tsx`; adding one is Add server with `?host=1`.
- **Roles** (`roles.ts`, tables `roles`, `user_roles`): `ROLE_PERMS` (host.* parts, srv.* on every server, own.*). `applyRoles` writes them into users.is_admin/can_create and the admin store (`editAdmin`); `AuthedAdmin.hostCan(perm)` and `rolePermissions` (`WebServer/authLogic.ts`); `/hosting` is gated by `hostPermsForPath`. `roleSync.ts`: Discord (bot token in setting `roles_discord_token`, never returned) and WordPress sites (setting `wp_sites`: `{ appId, url, secret }`, POST `?rest_route=/gmadmin/v1/roles` signed with `X-GmAdmin-Signature`).
- **Sign in with gmAdmin** (`oidc.ts`): `oidc-provider` mounted at `/oidc` (`oidcEarlyMw` before the body parser; it sets `req.originalUrl` so the library's own addresses keep the `/oidc` part), storage in table `oidc_store`, keys in settings `oidc_jwks`/`oidc_cookie_keys`, sites in `oidc_clients` (made by `saveOidcClient`). The consent screen (`oidcInteractionMw`) uses gmAdmin's session and is shown once per site and account.
- **App recipe settings and steps** (`recipes.ts` `parseSettings`/`parseSteps`, `appRecipes.ts` `checkRecipeSettings`/`runRecipeSteps`): see [recipe.md](recipe.md#settings-and-setup-steps). Steps run through the agent's `POST /api/apps/{id}/exec` (`agent/internal/apps/exec.go`: `docker compose exec -T`, `user`, `env`, `stdin` or `stdinBase64`; system.manage only). Files a step needs (WP-CLI, a plugin zip) are downloaded by gmAdmin (kept a week in `<data>/downloads`) and given on the command's input, so apps needn't reach the internet. Every app service gets `extra_hosts: gmadmin.host:host-gateway` (`convert.go` `addHostGateway`): a site on gmAdmin's own machine reaches gmAdmin there.
- **WordPress** (`recipes/wordpress.yaml`, `wordpress.ts`, plugin `recipes/files/wordpress/gmadmin.php`): `gmadmin-signin` installs OpenID Connect Generic Client (from wordpress.org) and gmAdmin's plugin, whose settings are the WordPress option `gmadmin_settings` (never a public file). Sign-ups on the site come to `POST /oidc-sites/account` (`wpSitesMw`, signed with the site's secret). Removing the app forgets the site (`forgetWpSite`). Test: `/tmp`-style end-to-end with a real browser (host installs it, a second account signs in through gmAdmin, roles given and taken, a sign-up made with WP-CLI).

### The assistant

An AI built into the panel: **Ask** in the top bar opens it (a panel on the right, the whole screen on a phone). On a server's pages it's about that server.
- Host: **Host area → Assistant**: the provider (Anthropic, OpenAI, OpenRouter, Ollama, or another OpenAI-compatible API, with its address), the API key (kept in the hosting database, never sent to the panel), the model (listed by the provider), **Test it**; who can use it (off, only the host, everyone with an account); whether it may offer changes and read servers' consoles and settings; free questions a day, credits per question after that, and what happens without enough credits; what each tier gives (Included, free questions or unlimited, credits after); this month's questions, changes and the approximate cost at the provider (prices from OpenRouter's public model list, shown in the host's currency; Ollama costs nothing). **Test it** for Ollama says where it runs (the GPU by name, or the processor; read from Ollama's own log line "inference compute", setting `ollama_compute`) and how many words a second it writes. **Install Ollama** times a small model on the machine first, then takes a few popular kinds of model that can use tools (`ollamaFamilies`), of each the biggest that still writes fast enough to read along (`READABLE_TOKENS_PER_SECOND`) and the next size up, and asks each three questions where it must call gmAdmin's tools (`TOOL_TEST`: change a setting, find an addon, send a command). The one that gets most right wins (then: fast enough, then bigger); only the best so far stays downloaded. Host area → Assistant says what was picked and why (setting `ollama_pick`); an AMD/Intel GPU is passed to it (`/dev/dri`, Vulkan).
- What it knows: the sections of `docs/ai.md` (parts 1 and 2) and `docs/permissions.md` that fit the question (at most 3 plus the overview, about 6000 characters: `docsFor`), the person's servers, and for the server it's about: its game, state, players, what the person may do on it, and (if allowed, and the person may see them) its settings and the last 80 console lines. Console text is marked as data, not instructions.
- Answers stream in word by word (Anthropic, OpenAI-compatible and Ollama with `keep_alive` 30m); **Stop** ends one (`POST /gmadmin/assistant/jobs/:id/stop`).
- It can look things up: `search_workshop` (Steam), `search_mods` (Modrinth).
- Changes: the AI can only call `offer_*` tools (console command, start/stop/restart, add an admin, allowlist, ban, make a server, add a Workshop item, install a mod, change a setting). Workshop and mod cards show the item's picture, details and link; the tools also take a name and search for it. gmAdmin checks each offer against the person's permissions and writes the card's lines itself. Nothing happens until the person clicks **Do it**; then gmAdmin calls its own routes as that person (same checks), the action log says "(with the assistant)", and the change is counted. The result card says DONE or DIDN'T WORK; a console command waits 3 seconds and reads what the game answered (an unknown command is DIDN'T WORK), and the card offers the next step (Restart the server, Workshop & addons, Plugins, Open it).
- Every answer shows "Answers might not be perfect. Check them before you rely on them."
- The host isn't counted or charged. Accounts on a tier: the tier's setting decides; otherwise the host's numbers. A question is charged after it was answered.
- Code: `core/modules/Hosting/assistant.ts` (settings, allowance, the providers: `@anthropic-ai/sdk`, `openai`, Ollama's own `/api/chat` so the question isn't cut short), `core/routes/gmadmin/assistant.ts` (context, offers, jobs: a question runs as a job and the panel asks `GET /gmadmin/assistant/jobs/:id` for the answer), panel `pages/assistant/`. Table `assistant_use`, `plans.assistant`.

### Addresses, ports, domains; the host's view; support

- **Address page** for game servers (`/server/address`: `core/routes/gmadmin/serverAddress.ts`) and apps (`/app/<id>/address`): the ways a machine offers (`nodes.ways`, `core/modules/Hosting/domains.ts`: local, playit, forward, https, hostDomains, ownDomains; Host area → Nodes and Settings), ports (game servers: allocations; apps: agent `PUT /api/apps/{id}/ports`, `agent/internal/apps/ports.go` `SetPorts`, store recipes keep `*.orig`), and a name: the host's domains (table `domains`, Cloudflare API: `setHostName` makes A/CNAME and, for Minecraft, SRV records; `domain_names` remembers them) or an own domain (`setOwnName` checks DNS). `GET /gmadmin/ports/check` says who has a port (agent `GET /api/ports/check`: Docker's published ports, else the program from `/proc`: `agent/internal/apps/owner.go`) and a free one near it.
- Wings listens on 40122 (`DEFAULT_WINGS_PORT`), not 8080: `initLocalNode` moves an old local Wings and restarts it (the entrypoint watches `.restart` in the Wings config folder).
- **Host area → Overview** lists servers and apps of every account; the host opens and runs any. `recordHistory` writes "<name> (the host)" when the host changes another account's server.
- An account with no server permissions sees no servers (`AuthedAdmin.canAccessServer`).
- **Support** (`support_contact` setting, Settings → Support): accounts' Support menu item, error toasts and the crash page point to the host's support (`panel/src/lib/support.ts`); gmAdmin's GitHub only for the host.
- **Admins inside games**: the fourth player list (`admins` in `playerSources.ts`: Minecraft `ops.json` with levels; Garry's Mod table `ingame_admins`, levels in `builtinLists.ts` `LEVEL_PERMS`). `nuiAuthLogic` lets them into the in-game menu without a login. The assistant offers it with `offer_ingame_admin`.
- **Mandatory addons for Garry's Mod** (Library → the game): Workshop items (with "Players download it") or an addon .zip from a link; `applyMandatoryGmod` before each start puts them on the server's Workshop list as `required` (its owner can't remove them). Subscribing to a Workshop item asks whether players download it, with Steam's type (`gmodTypeOf`) as a hint.

### Shared folders, recipe folders, accounts' pool and email

- **Shared folders** (`core/modules/Hosting/sharedFolders.ts`, Host area → Shared folders, `/hosting/shared-folders`): a folder on one machine (`node_id`, the agent's folder `root` + `path`), `mode` `ro`/`rw`. The machine's agent binds it at `/var/lib/pelican/shared/sf-<id>` for Wings (`PUT /api/wings/shared/{name}`, read-only bind for `ro`; made again after a restart: `keepWingsShared`), since gmAdmin's Wings runs in its container and can't see network folders.
- **Recipe folders** (`recipes.ts` `parseSlots`): `readonly-folders`, `readwrite-folders`, `temp-folders` (`{ key: { to, ask } }`) and `plan-only` (tier names). `fillSlots` turns the picks (`{shared}`, `{own}`, or the host's `{root, path}` for an app) into `GivenFolder`s; the host's defaults and tiers are the setting `recipe_settings` (`PUT /hosting/recipes/:id/settings`); `checkRecipePlan` refuses other tiers. A shared folder keeps its own access (a read-only one stays read-only in a read-and-write slot). A shared folder decides the machine (`mustNode` / `pickAppNode`).
- **Game servers**: `servers.folders` (JSON). Wings gets `mounts` (`wingsMounts`: shared → `/var/lib/pelican/shared/sf-<id>`, temp → `/var/lib/pelican/temp/<uuid>/<key>`); Wings' config has `allowed_mounts` for both and `BlockBaseDirMount: false` (`buildNodeConfig`, kept by `localNode.ts`). Before a start: `prepareServerFolders` (agent `POST /api/wings/temp`, emptied) and `makeOwnFolders` (Wings create-directory). The Files page (`routes/gmadmin/files.ts`) marks them (`mount`), lists a shared one through the agent (`/api/shared/files`, `/api/shared/download`) and refuses changes in them.
- **Apps**: `apps.folders`; the agent's `AppSettings.Mounts` (`agent/internal/apps/mounts.go`): shared → its real path, own → `data/folders/<key>`, temp → `temp/<key>` (emptied on Start), added to the main part's volumes (`withMounts` in `convert.go`). The agent's Files API shows shared ones at the top (`read_only`) and refuses changes in read-only ones and to the folder itself (`resolveW`). An account's store app gets its own folders under `media/accounts/<account uuid>/app-<uuid>`, and its own root folder (`AppSettings.Account`: `accounts/<account>/shared` instead of the shared `shared`; `PUT /api/apps/<id>/account`).
- **Accounts**: `poolOf` (pools.ts) decides the pool; `limit_*`/`limit_servers` with `pool_kind = 'own'` is its own size. The host's account editor (`AdminsPage.tsx`) sets the email and **Email checked** (`POST /gmadmin/admins/email`), its tier or own size and node classes (`POST /gmadmin/admins/hosting` with `tierId`, `limits` or `free`, and `classes`; only what changed). The first tier's "Email checked" only counts while `emailReady()`.

### Allowlist, bans, the landing page, Steam

- **Allowlist and Bans** have their own pages for every game. For Garry's Mod (the `builtin` source) they are kept in the server's own gmAdmin database (txAdmin's, by Steam ID): `core/modules/Hosting/builtinLists.ts`, used by `routes/gmadmin/playerLists.ts` like a game's file or command lists. A player's database key in gmAdmin is their SteamID64.
- **Visitors at gmAdmin's address**: hosting on, the host's website (`sitePages.ts`, its Home page has real default text, and empty pricing/games blocks hide with their heading); hosting off, `renderLanding()` (what gmAdmin is). Served in `core/modules/WebServer/index.ts`.
- **Steam**: login is on unless the host turns it off; with sign-up on, a Steam login with no account makes one (Sign up with Steam), otherwise it says the Steam account isn't linked to an account. Login, sign-up and Steam are limited by failed tries only (`authLimiter` in `router.ts`), and the message says until when; Link Steam (`routes/authentication/steamLink.ts`, panel `/account/steam`); pictures in `core/modules/Hosting/steamPictures.ts` (hosting database, once a day).
- **Install the agent** (compose installs): `routes/gmadmin/agentInstall.ts` asks the root helper `scripts/docker/agent-installer.js` (started by the entrypoint) through `/data/.agent-install/`. **Install Ollama**: `core/modules/Hosting/ollamaSetup.ts`.

### A server's Settings, History; updates; built-in extensions

- **Server Settings** (`panel/src/pages/server/ServerSettingsPage.tsx`): Game, Resources, Restarts, then `ServerMoreSettings.tsx`: **In-game** (games whose adapter has `inGameMenu`: the menu, admin names, language, what another addon shows instead), **Bans and allowlist** (games with `joinCheck`: ban checking, the messages players see, ban reasons), **Discord** (the server's own bot, when the host has Discord status on). They save through txAdmin's routes `POST /settings/configs/<card>` and `/settings/banTemplates`, per server. The old "More settings" page is gone.
- **History** (`ServerHistoryPage.tsx`, `GET /gmadmin/history`): every `logAction`/`logCommand` made for an explicitly picked server is also stored in the hosting database (`server_history`, `core/modules/Hosting/serverHistory.ts`), with a kind (Ban, Allowlist, Kick, Server, Command, Files, Settings...) read from the line's first words, and whether it was done with the assistant. Logins and host changes aren't a server's history. A new action's text should start like the existing ones so it gets its kind (see `KINDS`).
- **Check for updates** (Host area → Settings, `core/modules/Hosting/updates.ts`): compares the commit this image was built from (`build.json`, the `GMADMIN_COMMIT` build argument) with the last commit the repository's publish workflow built on main (GitHub's API; the repository comes from the build's package.json), and lists the commits between. **Update now** asks the root helper (`agent-installer.js`, `update-request` in `/data/.agent-install/`) to start a helper container on the machine that runs `gmadmin update` (install.sh installs) or `docker compose pull && up -d` in gmAdmin's compose folder, and writes how it went to `update.json`, which the new gmAdmin reads. Both run with the Compose project name, files and folder from gmAdmin's own container labels (`COMPOSE_PROJECT_NAME`, `COMPOSE_FILE`, `--project-directory`), plus the `.env` next to the compose file when that isn't the project folder (`COMPOSE_ENV_FILES`), so a gmAdmin run by an app manager (ZeroOS, gmAdmin's agent: `-p zeroos-<id> --project-directory data/files -f docker-compose.yml -f zeroos.yml --env-file .env`) is replaced in place with the same data folder. When gmAdmin's image ID is gone (an earlier download took its tag), the helpers use the image by name. The `gmadmin` command takes the project name from the running container too. The local node shows **Starting** (not down) until its Wings answers after gmAdmin starts or moves its port (`nodeStarting` in `wings.ts`, up to 3 minutes); after that, a node that doesn't answer shows **Not answering**.
- **Logins survive restarts and updates**: sessions are kept in `/data/sessions.json` too (`SessionMemoryStorage`), and the panel waits for gmAdmin to come back instead of logging out.
- **Built-in extensions** in Host area → Extensions: Payments (always on) and **Discord status** (`core/modules/Hosting/builtinExtensions.ts`, hosting setting `ext_discord_status`; off stops every server's bot).

### Nodes

**Host area → Nodes → Add a machine** shows one command for a new machine (Debian/Ubuntu, 64-bit): it installs Docker, joins gmAdmin, installs the agent (from gmAdmin's image, with its own key) and runs Wings. A node keeps free what the machine uses on its own (measured every minute) plus a margin; servers get the rest. Groups, whole nodes and the details: [hosting.md](hosting.md).

### The API

Two ways to talk to gmAdmin from outside:
- **The panel's own API** (what the panel uses): a session cookie plus the `X-TxAdmin-CsrfToken` header. Server-scoped routes take `X-GmAdmin-Server: <id>`. Main ones: `GET /gmadmin/servers`, `POST /gmadmin/servers/add` (accounts may add `classId`), `GET /gmadmin/billing`, `POST /gmadmin/billing/change` (`{tierId, period}`, `{units}`, `{classId, period}`), `GET /gmadmin/plans` (the pool and classes for Add server), `POST /gmadmin/node-server/move` (`{classId}`), `GET|POST /gmadmin/shares...`, `GET /gmadmin/dashboard`, `GET|POST /gmadmin/game` (game settings), `GET|POST /gmadmin/node-server` (resources, egg variables), `GET /gmadmin/list/players|allowlist|bans`, `POST /fxserver/controls` (`{action: "start"|"stop"|"restart"}`), `GET|POST /gmadmin/workshop/...`, `GET|POST /gmadmin/files/...`. Apps: `GET /gmadmin/store`, `GET /gmadmin/store/:sid`, `POST /gmadmin/apps` (`storeId` or `compose`, `name`, `nodeId`, `env`, `folders`, `gpu`, `net`: home|playit|forward|domain, `domain`, `classId`), `GET /gmadmin/apps/:id` (with `gm`: owner, pool, perms, move), `POST /gmadmin/apps/:id/move`, `.../start|stop|restart|logs|open|net|lan|gpu|folders|name|update|undo|check|builds|backups|compose|admins|jobs/:jid`, `DELETE /gmadmin/apps/:id?data=1`, files at `/gmadmin/app-files/...?app=<id>` (the same file API as servers). Host: `/gmadmin/nas...`, `/gmadmin/app-backups...`, `/gmadmin/sharing...` (`ports`, `forwards`, `router`, `claim`, `key`), `/gmadmin/import...`, `/gmadmin/folders...`. The host's routes are under `/hosting/...` (nodes, node-groups, games, recipes, pages, users, settings, pricing, tiers, classes, credits, free, accounts/:id/credits|pool|classes|billing).
- **The application API** for hosts' own systems (billing, bots): API keys, `/api/application/...`, and webhooks. See the API section of [hosting.md](hosting.md).


## Part 3: working on gmAdmin's code

### The repository

| Folder | What |
| --- | --- |
| `core` | The backend (TypeScript, bundled with esbuild). `modules/` stateful parts, `routes/` web routes (`routes/gmadmin` gmAdmin's), `lib/` helpers. |
| `core/modules/Hosting` | Nodes, games, servers on nodes, accounts, recipes, website pages, node measuring, the join command. `routes/admin.ts` is `/hosting/...`. |
| `core/modules/GameAdapters` | `gmod` and `egg`, and the `GameAdapter` type. |
| `core/modules/PluginManager` | Extensions. |
| `agent` | gmAdmin's agent (Go 1.26): `cmd/gmadmin-agent` (serve, status, doctor, apps, revert...), `internal/apps` (compose apps, backups, updates, LAN, the router, Caddy, ZeroOS takeover), `internal/server` (its API; `api_files.go` is Wings' file API for apps), `internal/storage` (network folders), `internal/playit`. |
| `scripts/gmadmin`, `core/cli.ts` | The machine's `gmadmin` command, and the part of it that runs inside gmAdmin's container. |
| `panel` | The web panel (React, Vite, Tailwind, shadcn/ui, wouter, jotai, swr). `src/layout` (top bar, side menus, router), `src/pages/host` (Host area), `src/pages/server` (a server's pages), `src/components/gm/bits.tsx` (PageHeading, Section, StatusPill, Meter, Segmented, Tag). |
| `gmod/gmadmin` | The Garry's Mod companion addon. |
| `recipes`, `plugins/verified.json` | Built-in recipes, the verified extension list. |
| `docs` | Documentation. Also the pages of the website. |
| `site`, `scripts/site/build.mjs` | gmAdmin's own website on GitHub Pages: the home page and Install & docs (written in `build.mjs`), `style.css`, `assets/` (the panel screenshot). Every file in `docs/` becomes a page; `install.sh` and `docker-compose.yml` are served too. `node scripts/site/build.mjs` builds it into `_site`; `.github/workflows/site.yml` publishes it when those files change on main. |
| `install.sh` | The one-command install. |
| `Dockerfile`, `docker-compose.yml` | The image (gmAdmin + Wings + the agent's binaries for amd64 and arm64) and how it's run. |

### Building and testing

```sh
npm install
npm run build                                  # panel + core into ./dist
docker build -t ghcr.io/mightyx3n/gmadmin:latest .   # the image
docker compose up -d                           # from a folder with docker-compose.yml
```

The agent: `cd agent && go build ./... && go vet ./... && go test ./...`. On a test machine, run it as root with `GMADMIN_AGENT_LISTEN=127.0.0.1:40121` (and `GMADMIN_STORE_URL` for a local copy of the app store); gmAdmin's container reads `/etc/gmadmin/agent.token` (mount `/etc/gmadmin:ro`).

Type checks (many old errors exist; check the files you changed): `npx tsc -p core/tsconfig.check.json` and `npx tsc -p panel/tsconfig.check.json`, and the panel's `npx vite build` (catches what tsc misses, like a stray `>` in JSX text).

How to test, the way this project expects:
- **Test as a real user, end to end, on the real image**: click through the panel (Playwright works well), make the server, start it, check the files, check the game answers. A screen that shows up is not a feature that works.
- **Test with real things**, not fakes you wrote: a real egg install, a real Wings, a real second machine for joining (a privileged Debian container with Docker works).
- **Check every layout size**: phone (390 px), the menu breakpoint (860/861 px) and desktop. Layouts size themselves from the screen (CSS grid `repeat(auto-fit, minmax(min(100%, Npx), 1fr))`), not fixed breakpoints per page.
- Clean up test servers, nodes and accounts afterwards.

### Rules of the project

- **The approved mockup decides the UI.** Follow it fully; if something can't or shouldn't be, say so and ask instead of quietly changing it.
- **No hardcoding.** Use what the system reports (Wings' machine stats, the egg's own settings, the game's own answers) instead of fixed numbers, names and lists. A rule for one game belongs in that game's egg, adapter or a per-game setting.
- **Fix, don't rewrite.** When something breaks, fix the existing code.
- **Plain words in the UI.** Short sentences, no jargon where a word will do ("Kept free for the machine itself", not "headroom").
- **Look for an existing tool first** (a library, an API, an egg feature) before writing one, and check its licence.
- Internal names still say `txAdmin`, `fxserver`, `fxRunner` (kept for merging from txAdmin). User-facing text says gmAdmin.

### Things learned the hard way

- Scripts run as `curl ... | bash` must keep everything in a function called at the end (`main </dev/null`): otherwise a command that reads stdin (like `docker compose`) eats the rest of the script.
- `/etc/os-release` sets `NAME`: don't use `NAME` as a variable in shell scripts that source it.
- Wings stops at start on machines without IPv6 unless its config has `docker.network.IPv6: false`.
- Wings refuses a power action while another runs ("another power action is currently being processed"): retry.
- A hosted Garry's Mod server keeps its port from the node's allocation; never let a settings save overwrite it.
- `node:sqlite` is used for the hosting database (`process.getBuiltinModule`), so Node 22+.
- Docker Hub rate limits (HTTP 429) can stop image builds; retry after a while.
- Routes that aren't about one server must be listed in `SERVERLESS_PATHS` (`core/modules/WebServer/middlewares/authMws.ts`), or accounts without a server get "You don't have access to this server".
- The agent's SQLite connections are limited to one: finish reading rows (`rows.Close()`) before another query, or it waits forever.
- An app's Docker Compose project is `gmadmin-<id>`, or `zeroos-<id>` for one taken over from ZeroOS (`Settings.Project`); compatibility names stay ZeroOS's (`zeroos-lan` network, the MAC seed, `ZEROOS_*` variables next to `GMADMIN_*`).
- gmAdmin decides "home or outside" for opening an app from the address the browser uses for gmAdmin (the agent only sees 127.0.0.1).
- Some machines' kernels have no SMB (CIFS) support: network folders need it (`mount.cifs`, `cifs-utils`), and the agent says so when adding one.
- Type checks: use `npx tsc -p core/tsconfig.check.json` and `npx tsc -p panel/tsconfig.check.json` (the normal tsconfigs use project references and stop at those).
