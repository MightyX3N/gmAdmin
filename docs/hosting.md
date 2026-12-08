# Servers, nodes and hosting

One gmAdmin runs as many game servers as you like, of any game, and switches between them with the server picker at the top of the menu. Each server keeps its own console, settings, players, bans, logs and schedules.

Every server runs on a **node**: a machine running [Wings](https://github.com/pelican/wings) (by the Pelican project, MIT). Every server is its own Docker container with its own RAM, storage and CPU limits, made from a Pterodactyl/Pelican egg. gmAdmin still runs it: the console, start/stop, restarts, players, files, addons and the in-game menu all work the same. Wings only hosts the container.

Wings is built into the gmAdmin image, so the machine gmAdmin runs on is always the first node. More machines can be added as nodes.

```
Browser ──► gmAdmin (with Wings) ──► one container per game server
               └──► Wings on other nodes ──► their game servers
```

## Start

On a Linux machine with Docker, the `docker-compose.yml` in the repository:

```sh
docker compose up -d
```

Open `http://<machine>:40120` and make the master account. gmAdmin makes this machine its first node by itself as soon as Wings is up, with what the machine reports: its RAM, its storage and its public address. The setup screen shows them so you can change the address (to a domain, say), and asks what you want to run first (a recipe like OpenRP, any game from the library, or nothing yet) and whether other people will make servers here.

**Ports** are picked for each server: its game's usual port when it's free (25565 for Minecraft, 27015 for the rest), else the next free one. On this machine gmAdmin checks what is really in use; on other machines it knows its own servers, and if a server can't start because something else holds its port, it moves to the next free one and starts again. Each server's Node settings page shows its ports (open them in your firewall or router, TCP and UDP) and can change them. To keep servers to fixed ports instead, add them on the node's Ports tab.

Wings runs inside the gmAdmin container as root (it needs Docker's socket); gmAdmin itself and the game servers run as `PUID`/`PGID`. gmAdmin writes Wings' config into `/data/wings`. Wings' log is `/var/log/pelican/wings.log` on the machine.

**Wings' folders must stay where they are.** `/var/lib/pelican`, `/var/log/pelican`, `/tmp/pelican` and `/etc/pelican` must be the same folders on the machine as inside the container. Wings gives Docker these paths for each game server, so if an app manager points them somewhere else, installs fail with `bind source path does not exist`. gmAdmin notices when an install never starts and says so in the server's console.

| Variable | Default | |
| --- | --- | --- |
| `GMADMIN_LOCAL_NODE_DIR` | `/data/wings` in the image | Where gmAdmin writes the config of the Wings built into it. |
| `GMADMIN_LOCAL_NODE_ADDRESS` | `127.0.0.1` | How gmAdmin reaches that Wings. |
| `GMADMIN_LOCAL_NODE_REMOTE` | `http://127.0.0.1:<panel port>` | How that Wings reaches gmAdmin. |
| `GMADMIN_PUBLIC_URL` | `http://localhost:<panel port>` | How people and nodes on other machines reach gmAdmin. Can also be set on the Hosting page. |
| `GMADMIN_EXTRA_CA_FILE` | not set | A PEM file with an extra certificate authority that installs trust (for networks that inspect HTTPS with their own certificate). |

## More machines

1. **Nodes → Add node**: a name, the address gmAdmin reaches the machine on, how much RAM and storage servers may use there.
2. The node's **Install Wings** tab shows two files. On the machine (Linux with Docker), save the first as `/etc/pelican/config.yml` and the second as `docker-compose.yml`, then `docker compose up -d`. The status turns green when gmAdmin reaches Wings.
3. **Ports** (optional): leave them empty and gmAdmin picks free ones for each server, or add the ones servers there may use, like `27015-27100`. Open the servers' ports in the firewall.

gmAdmin works with the files of servers on other machines through Wings: the file manager, CFG editor, addons, Workshop and mods/plugins all work there too. If gmAdmin's public address changes later, the node page says so: copy the new config to the node, since Wings only takes calls from the address it was set up with.

## Games

**Servers → Add server** lists the recipes, then every game in the built-in library (Pelican's egg collections, MIT), popular ones first. Picking one that isn't added yet adds it. **Game library → Upload egg** adds any other Pterodactyl or Pelican egg (JSON or YAML).

**Recipes** are games set up a certain way, like **OpenRP** (Garry's Mod with the OpenRP gamemode and CS:S content). Picking one makes the server from its game with its settings, and runs its steps right after the game's install. See [recipe.md](recipe.md).

Some games get more than a console:
- **Garry's Mod** has the gmAdmin addon: the in-game admin menu, players, bans, warnings, Workshop and addons in the panel.
- **Minecraft** (Paper, Purpur, Spigot, Folia, Velocity, BungeeCord, Waterfall) gets a **Plugins** page, and Fabric, Quilt, Forge and NeoForge a **Mods** page: search Modrinth and install with one click, for the Minecraft version the server runs. Mohist, Magma and Ketting get both.

**Minimum RAM and storage** are only what a game's own docs state, or what you set in the Game library. Most games state none, so gmAdmin doesn't make one up: it measures what servers of each game really use and shows "used up to … here" instead.

**SteamCMD** often fails a game's first install with `Failed to install app … (Missing configuration)`, and works when it simply runs again. gmAdmin runs it up to three times, and if it still fails the install is marked failed (instead of the egg's script carrying on as if it worked).

## A server's node settings

Servers on a node have **Node settings** in their menu: name, RAM, storage, CPU, the game's startup values, the image, and **Reinstall**. RAM, storage and CPU apply right away; startup values and the image on the next start. Reinstall stops the server, runs the game's install script again (its output shows in the Live Console) and starts it again if it was running.

## Admins and their servers

On the **Admins** page each admin either has the same permissions on **every server**, or **only some servers**, each with its own permissions. Admins with all permissions manage gmAdmin itself (servers, nodes, the game library, admins). An admin only sees the servers they have, and is only an admin in game on those.

## Hosting: accounts with their own servers

**Servers → Hosting** turns on hosting. Then other people can have an account here and make their own servers on your nodes, in a pool of RAM, storage, CPU and ports:

- **Storage and ports** count for every server the account has; **RAM and CPU** only while a server runs. Starting or resizing one that doesn't fit is refused with a message saying how much is free. Empty means no limit.
- **Anyone can sign up** puts "Create an account" on the login page. New accounts get the **pool for new accounts**. Change an account's pool, or whether it can make servers, on the Admins page.
- An account owns the servers it makes: it gets every permission on them, can change their node settings within its pool, reinstall and remove them. It only sees its own servers (and the ones you give it access to).
- Accounts make API keys for their own servers on their **Account** page.

With hosting off, only admins with all permissions make servers, and the API is off.

## API

Send an API key as `Authorization: Bearer <key>`. Everything is JSON. The API is only on while hosting is on.

**Application API** (`/api/application`, keys made on the Hosting page, full access) for a shop or billing system:

| | |
| --- | --- |
| `GET /users`, `GET /users/:id`, `GET /users/external/:externalId` | Accounts, with their pool limits and use. |
| `POST /users` | `{ username, email, password?, externalId?, canCreate?, isAdmin?, limits: { memory, disk, cpu, ports } }` (MB, %; `null` = no limit). Makes their gmAdmin login too. |
| `PATCH /users/:id`, `DELETE /users/:id` | Change (only what's given) or delete (only without servers). |
| `GET /servers`, `GET /servers/:id`, `GET /servers/external/:externalId` | Servers. |
| `POST /servers` | `{ userId, name, gameId, memory, disk, cpu, environment?, image?, nodeId?, externalId?, startOnCompletion? }` |
| `PATCH /servers/:id` | Resize, rename, game settings, or move to another account (`userId`). |
| `POST /servers/:id/suspend` | `{ suspended: true/false }` |
| `DELETE /servers/:id` | Deletes it, its files and its gmAdmin server (`?force=1` if its node is gone). |
| `GET /games`, `GET /nodes`, `GET /webhooks` | What's set up. |

**Client API** (`/api/client`, keys from an account's Account page, acts as that account): `GET /servers`, `POST /servers`, `GET /servers/:id`, `GET /servers/:id/stats`, `PATCH /servers/:id`, `POST /servers/:id/power` (`{ action: start | stop | restart }`, through gmAdmin like the panel's buttons), `POST /servers/:id/reinstall`, `DELETE /servers/:id`, `GET /games`.

## Webhooks

gmAdmin POSTs `{ event, timestamp, data }` to each webhook for the events it listens to: `server.created`, `server.installed`, `server.install_failed`, `server.updated`, `server.deleted`, `server.suspended`, `server.unsuspended`, `server.started`, `server.stopped`, `user.created`, `user.updated`, `user.deleted` (and `test`).

Each request has `X-GmAdmin-Event` and `X-GmAdmin-Signature: sha256=<HMAC-SHA256 of the body with the webhook's secret>`. Check it before trusting the request:

```js
const expected = 'sha256=' + crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex');
if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers['x-gmadmin-signature']))) return reject();
```

## Not there yet

- SFTP logins (Wings has SFTP, gmAdmin doesn't hand out logins yet): use the Files page.
- Backups and moving servers between nodes.
- Workshop for Steam games other than Garry's Mod: each of them installs Workshop items its own way, so gmAdmin only does it where it knows how.

## Planned: playit.gg

So players can join servers without opening ports. Not built yet. The plan, from how ZeroOS does it ([PLAYITDocs](https://github.com/MightyX3N/PLAYITDocs)):
- **One playit agent for gmAdmin**, linked to the host's account with playit's claim link, running the official agent container with the machine's network.
- **One tunnel per node, covering a range of ports** (`port_count` > 1, TCP + UDP). That uses far fewer tunnels than one per server. Servers on that node would then get their ports from inside the range.
- The range is made once, when playit is turned on for a node. playit has no "change tunnel" call, so adding ports later means making the tunnel again, which changes its public address (gmAdmin would say so first).
- playit doesn't say how much room an account has left. A create that doesn't fit fails and makes nothing; gmAdmin shows that and changes nothing. Because it happens when the node is set up, customers never run into it.
- Nodes gmAdmin's machine can't reach directly (another network) get their own agent on the same account.
- To find out first: how playit maps a range's public ports (same order as the local ones?), and whether one agent's key can make tunnels for another agent.
