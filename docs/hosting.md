# Servers, nodes and hosting

One gmAdmin runs as many game servers as you like, of any game, and switches between them with the server picker at the top of the menu. Each server keeps its own console, settings, players, bans, logs and schedules.

Every server runs on a **node**: a machine running [Wings](https://github.com/pelican/wings) (by the Pelican project, MIT). Every server is its own Docker container with its own RAM, storage and CPU limits, made from a Pterodactyl/Pelican egg. gmAdmin still runs it: the console, start/stop, restarts, players, files, addons and the in-game menu all work the same. Wings only hosts the container.

Wings is built into the gmAdmin image, so the machine gmAdmin runs on is always the first node. More machines can be added as nodes.

```
Browser ──► gmAdmin (with Wings) ──► one container per game server
               └──► Wings on other nodes ──► their game servers
```

## Start

On a fresh Debian or Ubuntu machine (64-bit), one command:

```sh
curl -fsSL https://mightyx3n.github.io/gmAdmin/install.sh | sudo bash
```

It installs Docker (with Docker's own script) if it isn't there, puts gmAdmin's `docker-compose.yml` in `/opt/gmadmin` and starts it, adds the `gmadmin` command (`gmadmin restart|start|stop|logs|status|update`), and prints the address to open. Running it again updates gmAdmin and keeps its data. [`install.sh`](../install.sh) can be read first. By hand, on any Linux with Docker: put the `docker-compose.yml` from the repository in a folder and run `docker compose up -d` there.

Open `http://<machine>:40120` and make the owner account within 15 minutes (missed it? `sudo gmadmin restart`). gmAdmin makes this machine its first node by itself as soon as Wings is up, with what the machine reports: its RAM, its storage and its public address. The setup screen shows them so you can change the address (to a domain, say), and asks what you want to run first (a recipe like OpenRP, any game from the library, or nothing yet) and whether other people will make servers here.

**Ports** are picked for each server: its game's usual port when it's free (25565 for Minecraft, 27015 for the rest), else the next free one. On this machine gmAdmin checks what is really in use; on other machines it knows its own servers, and if a server can't start because something else holds its port, it moves to the next free one and starts again. Each server's Node settings page shows its ports (open them in your firewall or router, TCP and UDP) and can change them. To keep servers to fixed ports instead, add them on the node's Ports tab.

Wings runs inside the gmAdmin container as root (it needs Docker's socket); gmAdmin itself and the game servers run as `PUID`/`PGID`. gmAdmin writes Wings' config into `/data/wings`. Wings' log is `/var/log/pelican/wings.log` on the machine.

**Wings' folders must stay where they are.** `/var/lib/pelican`, `/var/log/pelican`, `/tmp/pelican` and `/etc/pelican` must be the same folders on the machine as inside the container. Wings gives Docker these paths for each game server, so if an app manager points them somewhere else, installs fail with `bind source path does not exist`. gmAdmin notices when an install never starts and says so in the server's console.

| Variable | Default | |
| --- | --- | --- |
| `GMADMIN_LOCAL_NODE_DIR` | `/data/wings` in the image | Where gmAdmin writes the config of the Wings built into it. |
| `GMADMIN_LOCAL_NODE_ADDRESS` | `127.0.0.1` | How gmAdmin reaches that Wings. |
| `GMADMIN_LOCAL_NODE_REMOTE` | `http://127.0.0.1:<panel port>` | How that Wings reaches gmAdmin. |
| `GMADMIN_PUBLIC_URL` | `http://localhost:<panel port>` | How people and nodes on other machines reach gmAdmin. Can also be set in Host area → Settings. |
| `GMADMIN_EXTRA_CA_FILE` | not set | A PEM file with an extra certificate authority that installs trust (for networks that inspect HTTPS with their own certificate). |

## More machines

**Host area → Nodes → Add a machine**: pick its group and a name, and gmAdmin shows one command to run on the new machine (Debian or Ubuntu, 64-bit):

```sh
curl -fsSL https://<gmAdmin's address>/join/<code> | sudo bash
```

It installs Docker if it isn't there, joins gmAdmin (which gives it its Wings config) and runs Wings in a container (`gmadmin-wings`). The machine shows up on the Nodes page by itself. The command works once and for one hour; if the script stopped after joining (Docker trouble, say), running the same command again finishes it. gmAdmin's public address (Host area → Settings) must be reachable from the new machine, and gmAdmin reaches the machine on the address it called from, on port 40122 (Wings) and 2022 (SFTP). The address players use can be changed on the node's settings.

**What a node keeps free for itself.** Every minute gmAdmin asks each node's Wings what the machine has and uses. What the machine uses on its own (the system, Docker, Wings, and gmAdmin on the first machine) is everything it uses minus what its game servers use; gmAdmin keeps that much free (its highest, and for CPU its highest 5-minute average), plus a quarter, and for storage also a tenth of the disk for images and updates. Servers get the rest, and it follows the machine (more RAM, a bigger disk). A node's settings can turn this off ("Don't keep anything free on this node"); then the machine can run out of memory and stop servers when it does. Machines that don't tell Wings how big their disk is get a "Storage for servers" field instead.

**Node groups.** Every node is in a group (the first is Standard). A plan picks a group and gmAdmin picks the node in it, so stronger machines go in their own group, with plans that cost more. Groups are made, renamed and deleted (when empty) on the Nodes page.

**Whole nodes.** A node's settings can let plans hand it out whole: the account gets everything except what's kept free, and other accounts' servers never go there.

Ports are picked automatically on joined machines (see above). Nodes added by hand in older versions keep their settings.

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

A gmAdmin login either has the same permissions on **every server**, or **only some servers**, each with its own permissions. Admins with all permissions manage gmAdmin itself (servers, nodes, the game library, admins). A login only sees the servers it has; an account with no server permissions sees none. Owners let others manage their servers under their account → **Shared with others** (for some servers and apps only, if they want).

A server's own **Admins** page is about admins **inside the game**, like Allowlist and Bans: Garry's Mod keeps them in the server's gmAdmin database by Steam ID, with a level (Admin: everything in the in-game menu; Moderator: message, warn, kick, ban, spectate), and they get gmAdmin's in-game menu without a gmAdmin login. Other games use a source the host sets per game in the Library (Minecraft: `ops.json`, `op`/`deop` while it runs, levels 1 to 4).

**Host area → Overview** lists every server **and app** of every account, with their owner; the host can open, start and stop any of them and use all their pages. What the host changes on another account's server shows in its History as "hostadmin (the host)".

## Hosting: accounts with their own servers

**Servers → Hosting** turns on hosting. Then other people can have an account here and make their own servers on your nodes, in a pool of RAM, storage, CPU and ports:

- **Storage and ports** count for every server the account has; **RAM and CPU** only while a server runs. Starting or resizing one that doesn't fit is refused with a message saying how much is free. Empty means no limit.
- **Anyone can sign up** puts "Create an account" on the login page. New accounts get the **pool for new accounts**. Change an account's pool, or whether it can make servers, in its editor (Host area → Accounts & hosting → Edit), next to its **Email** (with **Email checked**: you know it's theirs, so they don't need the link) and its **Plans** (see below).
- An account owns the servers it makes: it gets every permission on them, can change their node settings within its pool, reinstall and remove them. It only sees its own servers (and the ones you give it access to).
- Accounts make API keys for their own servers on their **Account** page.

With hosting off, only admins with all permissions make servers, and the API is off.

## Plans, credits and free servers

Without plans, accounts make servers in their pool (above). With plans (**Host area → Plans**), accounts pay for servers with **credits**; an account that can make its own servers still has its pool, shown first on Add server as **Your pool** (servers and apps on no plan count in it):

- **A plan** gives RAM, storage, CPU and a number of servers (or **a whole node** from a node group, all of it except what the machine keeps free), on the machines of one **node group**, for all games or only some, and for games, apps or both (an app counts as one of the plan's servers, always running: see [Apps for accounts](apps.md#apps-for-accounts-hosting)). It has a price in credits per hour, day, week, month and/or year (untick a period to not offer it). Plans can be **locked** (the owner can only start, stop and restart, and manage admins, the allowlist and bans: no console, files, plugins or settings), hidden from the website, or given only by the host.
- **Add server**: accounts pick how often to pay and a plan; the first period is paid right away. A plan with room for more servers shows as "Your <plan>, already paid". The plan's servers share what it gives (storage and the number of servers always count; RAM and CPU while a server runs).
- **Billing** runs every minute. Plans billed **while the server exists** are paid ahead for each period. Plans billed **only while it runs** pay for running time: a period when a server starts, and the next when it's used up. Removing a plan's last server ends the plan.
- **When credits run out** (Host area → Credits & payments, or per plan): remove the servers right away; stop them and remove them after a grace period; or keep them but they can't start. Credits that come in later pay the plan right away. Accounts see a warning on **Credits & billing** a set number of days before a renewal they can't pay.
- **Changing plans** (Credits & billing → Change): the new plan is paid now, the unused part of the old one comes back as credits.
- **Giving a plan**: the account's editor (Accounts & hosting → Edit) has **Plans**: the plans it has (with **End**, which removes the plan and what is on it) and **Give a plan**, free from you (no credits, no end until you end it) or paid with their credits for a period. A plan you give shows on their Add server as "Your <plan>".
- **Credits**: the host gives (or takes) them on the Accounts page, or on a schedule (every day, a day of the week, a date of the month, or once) for every account, the accounts on a plan, or one account. Given credits are kept apart from paid ones and spent first, so a refund only ever covers what was paid. **Currency and rate** (Credits & payments) is the one currency every page shows money in: it starts as the host browser's country's currency, and the rate is credits per 1 of it. Payment extensions use it; a payment in another currency goes to **Unmatched payments**, or is converted with today's rate (ECB rates through frankfurter.dev) and shown as both ("£5.00 (DKK 44.81)").
- **Payment extensions** turn money into credits. The **Ko-fi** extension ([plugins/kofi](../plugins/kofi)) takes Ko-fi's webhook: donations, shop items and membership tiers give credits (or a plan, while the membership runs), and the account is found by its email, its linked Discord or an account code (like `GM-7K2Q`) in the Ko-fi message, in the order the host picks. Payments it can't match go to Unmatched payments, where the host gives them to an account.
- **Free servers** (Host area → Free servers): every account can get a server on a plan (usually a small, locked one) for free time per day, week or month, counted while it runs or while it exists, with unused time reset or carried over. When it's used up the server stops (or goes on with credits, at the plan's shortest price). The host can ask for a checked email (only while gmAdmin can send the link: without a mail server set it doesn't stop anyone, and the host can tick Email checked on an account) or a linked Steam/Discord, keep free servers for accounts that don't pay, limit the games, and remove free servers not started for some days.
- **Sharing** (top right → Shared with others): an account invites another account (by name or email) to use and manage some of its servers, make new servers on its plans (the owner pays), delete its servers, see its billing, or invite others. The invited account accepts on the same page.
- **Email**: accounts add their email in Your account → Email. With a mail server set in Host area → Settings → Email, they get a link to check it.
- **The website**: the Plans & pricing block (`[plans]`, `<gm-plans></gm-plans>`) lists every plan that isn't hidden.

The application API can do the same as the host: `POST /accounts/:id/credits` (`{ amount, kind: 'paid' | 'given', what?, ref? }`, `ref` makes the same payment count once), `POST /accounts/:id/plans` (`{ planId, period? }`: without a period it's given by the host), `GET /plans`, `GET /credits`.

## Shared folders

**Host area → Shared folders**: folders on a machine (one of its own folders, or one of its network folders) that recipes give to apps and game servers, **read-only** (the default: nothing in it can be changed, added or deleted by them) or **read and write**. Media for Jellyfin, a modpack for Minecraft servers, maps or content for Garry's Mod. A recipe says which folders it gives (`readonly-folders`, `readwrite-folders`, `temp-folders`, see [Recipes](recipe.md#folders)); the recipe's Edit page says what each is filled with and which plans can use it. Apps and servers that get a shared folder go on its machine (Docker and Wings only give a container folders on their own machine): to use a network folder on another machine, add it there too and share it from there. A shared folder can't be removed while something uses it.

Game servers get them through Wings: gmAdmin's agent puts each shared folder at `/var/lib/pelican/shared/sf-<id>` (a read-only bind when it's read-only) and the temporary folders under `/var/lib/pelican/temp`, and Wings is allowed to mount from there (`allowed_mounts`, `BlockBaseDirMount: false` in its config). Machines joined before this keep their Wings config: add those two lines to theirs.

## The assistant

**Host area → Assistant** turns on an AI that answers questions in the panel (**Ask** in the top bar) and can offer changes the person makes with **Do it**.

- **The AI.** Ollama on your own machine is the default: free, and questions never leave the machine. Its address is filled in (`http://127.0.0.1:11434`) and it needs no key. When Ollama isn't there, **Install Ollama** installs it as an app (with gmAdmin's agent first if it's missing), and picks a model for this machine: it times a small model, tries a few popular kinds that can use tools (each at the biggest size that still writes about 15 words a second, and the next size up, within about half the free memory), asks each a few questions where it has to use gmAdmin's tools, and keeps the one that gets them right; the others are deleted. The page says what it picked and why ("Picked qwen2.5:1.5b: it used gmAdmin's tools right in 3 of 3 questions…"). **Download another model** takes any name from Ollama's model list. The other providers: Anthropic (Claude), OpenAI, OpenRouter, or another OpenAI-compatible API (give its address); give the API key, it stays on this machine. **Test it** always works and says what's missing (an address that doesn't answer, no model, no key).
- **Who can use it:** off, only the host, or everyone with an account. "It can make changes, after asking": it shows a card with what it will do, and only does it after **Do it**, with that person's own permissions. "It can read servers' consoles and settings": they are sent to the provider with the question.
- **Cost:** free questions a day per account, then credits per question, and whether people without enough credits must wait until tomorrow or may ask anyway. 0 credits per question makes it free and unlimited. **Per plan** changes this for accounts with that plan (included or not, free questions or unlimited, credits after). The host's own questions aren't counted.
- **Use:** questions this month, changes made, and about what it cost at the provider.
- Every answer says it might not be perfect. Changes made with it show in the server's action log with "(with the assistant)".

## Your website, or a page about gmAdmin

With hosting on, visitors at gmAdmin's address get the host's website (Host area → Website pages). Before the host writes anything, its Home page already says something real: what people get, how it works, the games (only when there are some) and the plans (only when there are some; "See pricing" goes to them). Pages are written with blocks (headings, text, pictures, buttons, cards, the plans, the games), in HTML or in BBCode.

With hosting off there's no website: visitors who aren't logged in get a page about gmAdmin (what it is, how to start) with **Log in**.

## Logging in with Steam

On by default (Host area → Settings). An account links its Steam account in **Your account → Link Steam** (it signs in through Steam once), or by typing its Steam ID under Identifiers. Then it can log in with Steam, its picture in the panel comes from Steam (looked up once a day; with the host's Steam Web API key, or from the public profile), and in-game admin knows its Steam ID.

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

## How players reach a server: its Address page

Every server on a node has an **Address** page (its owner and the host):

- **From anywhere:** the local network, **playit.gg** (a tunnel per port, no router setup) or **port forwarding**
  (the router is asked with UPnP / NAT-PMP; if it doesn't answer, the page says what to set up). The host decides
  which ways each machine offers (**Host area → Nodes → a node → How servers and apps on it can be reached**; new
  nodes start with **Settings → New machines can be reached by**).
- **Ports:** the game's port and extra ones (for plugins: voice chat, a web map), as extra allocations. A new port
  is checked free on the machine (a taken one says what has it), and a free one is filled in. They count against
  the account's ports.
- **Name:** a name on one of the host's domains, or the owner's own domain. **Settings → Domains** holds the host's
  domains with a Cloudflare API token each ("Edit zone DNS" for that domain), who may use them (everyone, only the
  host, accounts on certain plans) and what names start with. gmAdmin makes the DNS records (an A record to the
  machine, or a CNAME to the playit address; for Minecraft also an SRV record so players type only the name) and
  removes them when the name changes or the server goes. An own domain is checked to point to the machine, and the
  page says which records to make.

**Host area → Sharing online** still shares any port or game server by hand. See
[Apps and your home server](apps.md#sharing-online-playitgg-and-port-forwarding).

## Support

**Settings → Support:** where accounts get help (a link like a Discord invite, or an email). Accounts see it as
**Support** in their menu and on error messages ("For help, contact the host: …"). Without one, accounts get no
Support link. gmAdmin's GitHub is only shown to the host (Support in the host's menu, and when gmAdmin itself crashes).
