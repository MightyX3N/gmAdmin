# gmAdmin Hub

The hub is for hosting many game servers, for yourself or as a hosting company: one page with a server list, accounts, and the machines (nodes) the servers run on. Every server still gets its own gmAdmin panel.

- **Accounts** get a pool of resources (RAM, storage, CPU, ports) and split it across as many servers as they want.
- **Any game** from a Pterodactyl/Pelican egg: 261 games are in the built-in library, and any other egg can be uploaded.
- **Nodes** are machines running [Wings](https://github.com/pelican/wings) (by the Pelican project, MIT), the same agent Pterodactyl and Pelican use. Add as many as you like.
- **API keys and webhooks** let a shop or billing system create accounts, give them servers and resources, and hear about what happens.

## How it fits together

```
Browser ──► Hub (this) ──► Wings on each node ──► one Docker container per game server
                                                    └─ gmAdmin runs inside it and starts the game
```

The hub talks to Wings the same way Pelican's panel does. Each game server is its own container, made from its egg's image, with gmAdmin mounted in. gmAdmin starts the game, so every server has its own gmAdmin panel (console, schedules, files, Discord status, plugins, and for Garry's Mod everything else too).

## Install the hub

Most people run everything on one machine (Linux with Docker). Copy `docker-compose.hub.yml` there and start it:

```sh
docker compose -f docker-compose.hub.yml up -d
```

This starts three things: the **hub**, **Wings** (which runs the game servers) and **gmadmin-runtime**, which copies gmAdmin onto the machine (`/var/lib/pelican/gmadmin`) for the servers' own panels and then stays idle (so app managers don't report it as stopped). The hub writes Wings' config into the `wings` folder next to the compose file, so there's nothing to copy by hand. On the very first start Wings restarts a few times until that config is there.

Open `http://<machine>:8000`. The first visit creates the host admin account, then offers **Use this machine as a node**:
- **RAM** and **storage** are filled in with what the machine has (from Wings). Lower them if the machine also runs other things.
- **Address for players** is where players join. It's filled in with the address you opened the hub on if that's a public IP or domain; otherwise with your public IP, looked up online. Home-network names like `server.local` or `nas.lan` are refused, since players outside your home can't use them. A domain pointing at your home works too.
- **Ports for game servers**: ports something else on the machine already uses are skipped (you're told which). Open the rest in your firewall or router.

You can also do it later from **Nodes → Use this machine**.

**Open gmAdmin panel** for servers on this machine uses the address you opened the hub on, so it works from inside your home too.

Both the hub and Wings use the machine's network (`network_mode: host`), so they reach each other on the machine itself. Wings' API only listens on `127.0.0.1` there; only the hub talks to it. Only the Wings container gets access to Docker.

The address you used for the first setup becomes the hub's public address (change it in **Settings** if needed, for example to your HTTPS domain). For HTTPS, put a reverse proxy (Caddy, nginx, Traefik) in front of port 8000 and set `HUB_TRUST_PROXY=true`.

**Wings' folders must stay where they are.** `/var/lib/pelican`, `/var/log/pelican`, `/tmp/pelican` and `/etc/pelican` must be the same folders on the machine as inside Wings. Wings starts each game server as its own container and gives Docker these paths, so if an app manager (or you) points them somewhere else, installs fail with `bind source path does not exist`. The hub notices when an install never starts and says so in the server's console.

To run only the hub on a machine (with game servers on other machines), use `docker-compose.hub-only.yml` instead.

| Variable | Default | |
| --- | --- | --- |
| `HUB_PORT` | `8000` | Port of the web page and API. |
| `HUB_DATA` | `/data` | Where the database is kept (`hub.sqlite`). |
| `HUB_PUBLIC_URL` | the address used for the first setup | The address people and nodes use to reach the hub. |
| `HUB_TRUST_PROXY` | `false` | Trust `X-Forwarded-*` headers from a reverse proxy. |
| `HUB_LOCAL_NODE_DIR` | not set (`/wings` in `docker-compose.hub.yml`) | Folder shared with Wings on the same machine. When set, the hub writes Wings' config there and offers **Use this machine**. |
| `HUB_LOCAL_NODE_ADDRESS` | `127.0.0.1` | How the hub reaches that Wings. |
| `HUB_LOCAL_NODE_REMOTE` | `http://127.0.0.1:<HUB_PORT>` | How that Wings reaches the hub. |
| `PUID` / `PGID` | `1000` | User the hub runs as (the data folder is given to it). |

To update: `docker compose -f docker-compose.hub.yml pull && docker compose -f docker-compose.hub.yml up -d`. Game servers get the new gmAdmin on their next restart.

## Add more machines (nodes)

1. **Nodes → Add node**: a name, the address the hub reaches the machine on, how much RAM and storage servers may use there.
2. The node's **Install Wings** tab shows two files. On the machine (Linux with Docker), save the first as `/etc/pelican/config.yml` and the second as `docker-compose.yml`, then run `docker compose up -d`. This starts Wings and copies gmAdmin onto the machine (`/var/lib/pelican/gmadmin`) for the servers' own panels. The status at the top turns green when the hub reaches Wings.
3. **Ports**: add the ports servers on this node may use, like `27015-27100`. Each server takes the ports its game needs, plus one for its gmAdmin panel. Open them in the firewall.
4. Once Wings is connected, the node's **Settings** show how much RAM and storage the machine has, with **Use all of it**.

To update gmAdmin on a node: `docker compose pull && docker compose up -d` there. Servers get the new version on their next restart.

## Games

**Games → Add from library** lists the games from Pelican's egg collections (MIT). Pick the ones you offer. **Upload egg** adds any other Pterodactyl or Pelican egg (JSON or YAML).

For each game you can set:
- the **minimum RAM, storage and CPU** a server of it needs. They're filled in from the egg's own docs when they state them; otherwise it's 256 MB RAM and 1 GB storage until you set them;
- how many **ports** each server gets;
- whether servers of it get their own **gmAdmin panel** (on by default);
- whether customers can pick it (**Available**).

## Accounts and their pool

Each account has a pool: RAM, storage, CPU (100% = one core) and ports. Empty means no limit.

- **Storage and ports** count for every server the account has.
- **RAM and CPU** only count while a server is running. An account can have several servers and switch between them, but only start as many as fit. Starting one that doesn't fit is refused with a message saying how much is free.
- Servers can't be made smaller than their game's minimum.

Turn off **Can create servers** for accounts that should only get servers from you or your shop. **Settings → Anyone can sign up** opens sign-ups, with a pool for new accounts.

## A server's own gmAdmin panel

On a server's page, **Open gmAdmin panel** signs you in to that server's gmAdmin (a one-time link, no password). The owner is the panel's master account; host admins sign in as admins with all permissions.

The panel is reached directly on its node, on the server's panel port, over plain HTTP. For HTTPS there, put a reverse proxy on the node too. The panel only runs while the server runs.

gmAdmin needs a glibc-based image (Debian, Ubuntu: almost every egg image). In images where it can't run (Alpine), the game starts directly without a panel.

## API

Send an API key as `Authorization: Bearer <key>`. Everything is JSON.

**Application API** (`/api/application`, keys from **API & Webhooks**, full host admin access):

| | |
| --- | --- |
| `GET /users`, `GET /users/:id`, `GET /users/external/:externalId` | Accounts, with their pool limits and use. |
| `POST /users` | `{ username, email, password?, externalId?, canCreate?, isAdmin?, limits: { memory, disk, cpu, ports } }` (MB, %; `null` = no limit). |
| `PATCH /users/:id`, `DELETE /users/:id` | Change (only what's given) or delete (only without servers). |
| `GET /servers`, `GET /servers/:id`, `GET /servers/external/:externalId` | Servers. |
| `POST /servers` | `{ userId, name, gameId, memory, disk, cpu, environment?, image?, nodeId?, externalId?, startOnCompletion? }` |
| `PATCH /servers/:id` | Resize, rename, game settings, or move to another account (`userId`). |
| `POST /servers/:id/suspend` | `{ suspended: true/false }` |
| `DELETE /servers/:id` | Deletes it and its files (`?force=1` if its node is gone). |
| `GET /games`, `GET /nodes`, `GET /webhooks` | What's set up. |
| `GET /local-node`, `POST /local-node` | Whether the hub's own machine can be a node, and add it: `{ name, memory, disk, publicIp, ports }`. |

**Client API** (`/api/client`, keys from the account page, acts as that account): `GET /servers`, `POST /servers`, `GET /servers/:id`, `GET /servers/:id/stats`, `PATCH /servers/:id`, `POST /servers/:id/power` (`{ action: start | stop | restart | kill }`), `POST /servers/:id/reinstall`, `DELETE /servers/:id`, `GET /games`.

## Webhooks

The hub POSTs `{ event, timestamp, data }` to each webhook for the events it listens to: `server.created`, `server.installed`, `server.install_failed`, `server.updated`, `server.deleted`, `server.suspended`, `server.unsuspended`, `server.started`, `server.stopped`, `user.created`, `user.updated`, `user.deleted` (and `test`).

Each request has `X-GmAdmin-Event` and `X-GmAdmin-Signature: sha256=<HMAC-SHA256 of the body with the webhook's secret>`. Check it before trusting the request:

```js
const expected = 'sha256=' + crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex');
if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers['x-gmadmin-signature']))) return reject();
```

## Not there yet

- SFTP (Wings has it, the hub doesn't hand out logins yet): use the Files page in each server's gmAdmin panel.
- Backups and moving servers between nodes.

## Console history

A server's console keeps its history when you leave the page or reload:
- **While installing / after a failed install:** the hub follows every install itself (also when nobody has the page open) and keeps its output. If the node never starts the install (for example because the container can't be made), the hub marks it failed after about a minute and explains why.
- **Running:** the node replays the server's recent output.
- **Stopped:** the end of its last run, or the install output if it hasn't run yet.

## Planned: playit.gg

So players can join servers without opening ports. Not built yet. The plan, from how ZeroOS does it ([PLAYITDocs](https://github.com/MightyX3N/PLAYITDocs)):
- **One playit agent for the hub**, linked to the host's account with playit's claim link, running the official agent container with the machine's network.
- **One tunnel per node, covering its whole port range** (`port_count` > 1, TCP + UDP). That uses far fewer tunnels than one per server. A node's ports must then be one unbroken range, so "Use this machine" would look for a free range of that size instead of skipping single used ports.
- The range is made once, when playit is turned on for a node. playit has no "change tunnel" call, so adding ports later means making the tunnel again, which changes its public address (the hub would say so first).
- playit doesn't say how much room an account has left. A create that doesn't fit fails and makes nothing; the hub shows that and changes nothing. Because it happens when the node is set up, customers never run into it.
- Nodes the hub's machine can't reach directly (another network) get their own agent on the same account.
- To find out first: how playit maps a range's public ports (same order as the local ones?), and whether one agent's key can make tunnels for another agent.
