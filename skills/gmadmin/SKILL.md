---
name: gmadmin
description: Use when working with gmAdmin (the game server and home-server panel): helping someone set up a server, permissions or players in it, writing a recipe, an extension (plugin), game support or Garry's Mod Lua for it, or changing gmAdmin's own code.
---

# gmAdmin

gmAdmin is a web panel that runs game servers (every server a Docker container on a node with Wings, games from Pterodactyl/Pelican eggs), is a home server (Docker Compose apps, network folders, backups, sharing online, run by its agent `gmadmin-agent` on each machine) and can host other people (accounts with one pool each, tiers or per-unit pricing, node classes, billing through Paymenter, a public website). It started as a fork of txAdmin. The full guide is [`docs/ai.md`](../../docs/ai.md): read the part you need before doing anything non-trivial.

## Pick what the task is

| The person wants | Do this | Read |
| --- | --- | --- |
| Help using the panel (make a server, add an admin, allowlist, plugins, ports, the in-game menu, the Discord bot, updating gmAdmin) | Walk them through the panel's own pages, in its words: Add server, the server's Console/Players/Allowlist/Bans/History/Admins/Settings (In-game, Bans and allowlist, Discord sections), Host area (Settings → Check for updates) | ai.md › Setting up a server for someone; permissions.md |
| A game set up a certain way (a gamemode, plugins, files after install, shared folders like a modpack or media, tier-only) | Write a **recipe** (YAML); shared folders in Host area → Shared folders | ai.md › Making a recipe, › Shared folders; recipe.md › Folders |
| A new feature in gmAdmin itself (a page, an API, a recipe step, a Lua addon) | Write an **extension** | ai.md › Making an extension; plugins.md; examples/plugins/hello-world |
| A game that isn't in the library | Add its **egg** (Host area → Library); only write a game adapter if the egg can't do it | ai.md › Adding support for a game |
| Pools, tiers, node classes, free servers, payments (Paymenter, its Ko-fi extension, its theme), moving servers | Host area → Pricing / Payments / Free servers; `recipes/files/paymenter` (Paymenter's side); a new way to pay: a Paymenter extension | hosting.md › Pricing; ai.md › Pools, pricing, node classes; plugins.md › Payment extensions |
| The assistant (AI in the panel) | Host area → Assistant; Ask in the top bar | hosting.md › The assistant; ai.md › The assistant |
| A server's or app's Address (ways, ports, domains), an app (Jellyfin, Nextcloud...), network folders, app recipes, your own compose apps, backups, reaching an app from outside, moving from ZeroOS | Add server → Apps; the app's pages; Host area → Network folders / Sharing online / Library → Apps / Import from ZeroOS; `sudo gmadmin ...` on the machine | apps.md; ai.md › Apps, network folders and sharing online |
| Extra pools (test, given), transfers, host servers, roles (with Discord and WordPress), Sign in with gmAdmin, WordPress | Host area → Host servers / Roles / Accounts (editor tabs); Pricing → Test pool; Add server → Apps → WordPress | hosting.md › More pools, Host servers, Roles, Sign in with gmAdmin, WordPress; ai.md › More pools, transfers… |
| Garry's Mod Lua that talks to gmAdmin | Use the `GMADMIN` table and `gmAdmin_Event_*` hooks | lua.md |
| A change to gmAdmin's code | Find the part (core, panel, Hosting, GameAdapters), follow the project rules | ai.md › Part 3 |

## Recipes

1. Find the game's library file (Host area → Library) for `game:`.
2. Set the game's own settings under `variables:` (the egg's variable names, like `MINECRAFT_VERSION`, `GAMEMODE`).
3. Add `tasks:`. The fields are exact: `write_file` → `file`, `data`; `download_file` → `url`, `path`; `download_github` → `src`, `dest`. Paths are inside the server folder.
4. Start with `$engine: 4`. Add it in Host area → Recipes; gmAdmin checks it before saving.
5. Check: make a server from it and look at its files.
6. App recipes (`app:`) can ask `settings:` and run `setup:` steps (`wp …` is WP-CLI); mark host-only parts `host-only: true` (recipe.md › Settings and setup steps).

## Extensions

1. `plugin.json`: `id` (lowercase, 2–32), `name`, `version`, `main`, optional `pages`, `gmodAddon`, `games`.
2. `main` exports `register(api)` (CommonJS). Use `api.registerRoute`, `api.registerRecipeTask` (returns **shell**, run in the install container with the server at `/mnt/server`), `api.onServerEvent`, `api.sendServerEvent`, `api.runCommand`, `api.getPlayers`, `api.plugin.dataPath`.
3. Something about accounts or payments: `"global": true` (runs once, gets `api.registerHook` for public addresses and `api.payments`). A settings page with `"place": "credits"` is linked on Host area → Payments.
4. Pages call `/plugins/<id>/api/<route>` with `X-TxAdmin-CsrfToken: window.gmAdmin.csrfToken`.
5. Zip the folder and upload it in Host area → Extensions. It runs on every server (or only those in `games`), each with its own data.
6. Check: the card shows no error, its page opens, its route answers, its recipe step works in a real recipe.

## Helping someone in the panel

- Use the panel's own names for things (Add server, Host area, Settings → Game, Kept free for the machine itself). Don't invent menu paths: check ai.md or the panel.
- Account permissions and game permissions are different: gmAdmin's permissions (the server's Admins page) vs the game's own (LuckPerms, ULX), set in the game.
- Ports: players join on the address in the server's header. Open the port (TCP and UDP), or share it in Host area → Sharing online (playit.gg, or the router by UPnP).
- When the panel can't be reached: `sudo gmadmin status`, `doctor`, `logs`, `revert`, `reset-password <name>` on the machine.
- Say plainly when you aren't sure, and how to check.

## Working on gmAdmin's code

- The approved mockup decides the UI. Follow it fully; ask before changing it.
- No hardcoding: use what Wings, the egg or the game reports. Game-specific rules go in the egg, the adapter or a per-game setting.
- Fix existing code instead of rewriting it.
- Plain, short words in the UI.
- Look for an existing library/API first, and check its licence.
- Layouts size themselves from the screen: `repeat(auto-fit, minmax(min(100%, Npx), 1fr))`; check 390 px, 860/861 px and desktop.
- Don't commit or push unless asked.

## Before calling anything done

- [ ] Built the image and tested it there, as a real user, end to end (not only that the page shows up).
- [ ] Tested with real things (a real egg install, real Wings, a real app through the agent), not fakes.
- [ ] Changed the agent? `go vet ./... && go test ./...` in `agent/`, and ran the new binary as the machine's agent.
- [ ] Checked phone and desktop layouts.
- [ ] Cleaned up test servers, nodes and accounts.
- [ ] Updated the docs that describe what changed (including `docs/ai.md`).
