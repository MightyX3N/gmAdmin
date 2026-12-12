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

**Allocations** (a node → Allocations): the IP:ports the node gives out. **IPs** lists the machine's own IPs (read from it by the agent), each with an **alias** players see instead of the IP and **Can be given whole** (a pool can get that IP as its own IP). **Add allocations** takes one port, a range or several with commas; ports something on the machine already uses are left out, and named. Every allocation shows its pool and what uses it (or "Taken by the machine" when something outside gmAdmin took it since). gmAdmin never moves or takes a port by itself.

**Ways to reach it** (a node's settings): local network, playit.gg, port forwarding (on a machine whose public IP is on the machine itself, like a VPS, this is "the node's address": nothing to forward), Cloudflare Tunnel (web pages), a web address with HTTPS (apps), names on the host's domains, own domains, and ways extensions add. Only the ones turned on are offered on Address pages.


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

**Servers → Hosting** turns on hosting. Then other people can have an account here and make their own servers and apps on your nodes, in **pools**:

- **Anyone can sign up** puts "Create an account" on the login page. Whether an account can make servers, and its **Email** (with **Email checked**), are in its editor (Host area → Accounts & hosting → Edit).
- An account owns the servers and apps it makes: it gets every permission on them, can change their settings within their pool, reinstall and remove them. It only sees its own (and the ones shared with it).
- Accounts make API keys for their own servers on their **Account** page.

With hosting off, only admins with all permissions make servers, and the API is off.

## Pools: one per node

A **pool** is what an account has on one node (one pool per node): RAM, storage, CPU, a number of servers and apps, and **ports** (allocations given to the pool). Storage, ports and the number always count; RAM and CPU while a server runs; apps always run. **Home** shows each pool's limits on top. **Your pools** (account menu) lists them, with:
- **Ports**: the pool's allocations and what uses each. A game that needs exact ports (like Bedrock's 19132, set in Library → the game → Ports) only goes in a pool that has them, or on the pool's **own IP** (every port on that IP is the pool's).
- **Location**: move the whole pool to another node. Per node and plan the host decides: **free**, **a plan change** (through the shop: still one plan, one payment) or **not allowed**. Everything stops, files are copied (with the SQL server's data), it starts on the new node and the old copy is deleted only after that; if something fails, it starts again where it was. Addresses change (new ports), playit and Cloudflare addresses don't. The host can move any pool (Accounts → a pool → Move), also where its plan isn't sold.
- **Transfer**: a whole pool, with its plan and everything in it, to another account (they pay from its next renewal). Servers and apps transfer on their own Settings too, into one of the receiver's pools on the same node. Nobody pays for someone else.
- **SQL server**: a pool whose plan includes it can install one MariaDB (Databases → Install SQL server). It uses the pool's memory and disk and is only reachable inside the node (the game servers' Docker network), never from the internet. Each server and app makes its own databases on it (Databases page), each with a user that only reaches that database; passwords are kept sealed and Adminer opens signed in, server-side.
- Updating from older versions: each account's servers and apps are put in a pool per node they run on, with the size they had and the ports they use.

**Pool recipes** (Host area → Recipes, `kind: pool`) set up several servers at once in one pool, like a Minecraft network (Velocity and two Paper servers): parts that aren't public get a private port inside the node, and steps write the files that join them. Add server → From a recipe, or a shop plan that **comes set up** with one.

## The shop

**Host area → Shop** replaces billing sites: gmAdmin sells pools itself.
- **Products** (pool plans): a size (memory, disk, servers and apps, ports, assistant questions), **what it can run** (games and/or apps, everything in the Library or only some games, apps or groups like "every Minecraft kind"), whether it can have a SQL server, a **pool recipe** it comes set up with, and a **price per location** (node), with what moving a pool there does. **Options** add to the same price: its own IP, more ports, more memory or disk, unlimited assistant questions. Paid every month, 3 months or year (with a yearly discount and free days to try it).
- **Ways to pay**: **Stripe** and **PayPal** are built in (their keys are kept sealed and never shown again; their webhooks keep payments, renewals and cancellations in step), the **credits wallet** (off by default; a payment is all credits or all money, credit refunds go back to the wallet, packs of credits are bought with money), and more from extensions (`api.shop.payments.register`).
- **Orders** and **Plans that renew** (refund, cancel), **Coupons** (a percentage or an amount, once, the first 3 months or every month, a most uses and an end date, for one product or all), **Payments not matched** (from extensions like Ko-fi: give them to an account).
- When a payment fails, the pool pauses after the days the host set, and is deleted after more (its owner is emailed first).
- Accounts: **Shop** (pick a plan, its location and options, pay), **Plans & billing** (their plans, orders, credits), **Change plan** (pays only the difference). The host gives pools free on an account's **Pools** tab.
- **The website**: the plans block (`[plans]`, `<gm-plans></gm-plans>`) lists the shop's products that aren't hidden.

The application API can do the same as the host (see below).

## Host servers

**Host area → Host servers** (permission **Host servers**): game servers and apps that belong to the host itself, not to an account and not counted in any pool: the website, the assistant's Ollama. **Add a host server** makes one (the same as Add server, with **Make host server** and who may help: each helper gets all of it, its console and files, or only a look). gmAdmin's own ones (the assistant's Ollama) say **Used by …** and can't be deleted; others ask for their name to be typed before they are deleted. Existing servers and apps can be **adopted** as host servers. Host servers aren't on Home or in the server menu, for the host either: they are here. Someone the host gave one to sees that one on their Home, marked **Host server**.

## Roles

**Host area → Roles**: what people may do. Every account has one or more roles; together they give everything each one gives. **Owner** (everything; **Give to someone else** moves it), **Admin** (all of the host area) and **User** (every new account: make servers and apps in their pools, use the assistant) are there from the start; **Add a role** makes more.

- A role gives parts of the host area (Overview, Host servers, Nodes, Library and recipes, Accounts, Roles, Pricing, Payments, Website pages, Settings), things on **every** server (console, players and bans, files, settings, start and stop), and their own things. The host area shows only the parts someone's roles give, and the API refuses the rest.
- **Given to new accounts** gives it to every new account.
- **Elsewhere**: a role's **Discord role** (Host area → Roles → Discord: your Discord server and a bot token, kept like a password) is given and taken in Discord for accounts linked to Discord; its **WordPress roles** (several can be picked) are given and taken on WordPress host servers with **Roles in step** on. Only the WordPress roles some gmAdmin role gives are touched; others stay as they are.
- An account's roles are on the **Overview** tab of its editor (Host area → Accounts & hosting → an account). The editor's tabs: Overview (roles, name, email, password, log out everywhere), Pools (their pools, Ports, Move, give one free), Servers & apps, Billing (wallet, plans, orders), Linked.

## Sign in with gmAdmin

gmAdmin is an OpenID Connect provider (the [oidc-provider](https://github.com/panva/node-oidc-provider) library, MIT) at `<gmAdmin's address>/oidc`, so other sites the host runs sign people in with their gmAdmin account. gmAdmin adds the sites itself when it sets one up (the WordPress recipe's **Sign in with gmAdmin**). The first time someone uses it on a site they see **Sign in to <site>** (with their name and roles) and **Continue**; after that it goes through by itself. Not logged in to gmAdmin: its login comes first. A site gets the account's name, email and roles (`roles`, and `wp_roles`: the WordPress roles they give). Its secrets and gmAdmin's signing key stay in gmAdmin's settings.

## WordPress

The **WordPress** recipe (Add server → Apps → Ready-made, or Host area → Host servers → Add → Apps) installs WordPress with its database and does its setup: the site title, the language, the admin account and the address (no setup screen). As a **host server** it has a **Host only** part:

- **Sign in with gmAdmin**: a "Sign in with gmAdmin" button on WordPress's login (the OpenID Connect Generic Client plugin from wordpress.org, GPL, set up by gmAdmin). The first time someone uses it they get a WordPress account, linked to their gmAdmin account.
- **Roles in step**: see Roles above.
- **Accounts made in WordPress come to gmAdmin**: someone who signs up on the website gets a gmAdmin account with the roles new accounts get (matched by email when there is one already).
- **It is the main website**: the address is your domain itself (and www); gmAdmin stays on its own address.

gmAdmin's own small plugin ("gmAdmin", a must-use plugin: it can't be turned off or deleted, and gmAdmin puts its newest version on every site it set up whenever gmAdmin starts) does the roles and accounts, and keeps the OpenID Connect plugin on: it has no Deactivate or Delete, turning it off doesn't stick, and deleting it is refused, while WordPress still updates it. The setup also brings WordPress, its plugins, themes and languages to their newest versions, and turns on WordPress's automatic updates (new versions too, plugins and themes). Sign in with gmAdmin asks gmAdmin for its address every few minutes, so it follows gmAdmin's public address when that changes; what gmAdmin and the site send each other is signed with a secret each site gets. When an account adds the recipe it has no host-only part (and gmAdmin refuses those settings from accounts). The app's page shows the setup while it runs (**Setting up WordPress**, with the step); if it stops, it says why, with **Try again** (the steps can run twice). Opening the site before the setup is done shows WordPress's own setup screen. Recipes can have host-only parts of their own: see [Recipes](recipe.md#settings-and-setup-steps).

## Shared folders

**Host area → Shared folders**: folders on a machine (one of its own folders, or one of its network folders) that recipes give to apps and game servers, **read-only** (the default: nothing in it can be changed, added or deleted by them) or **read and write**. Media for Jellyfin, a modpack for Minecraft servers, maps or content for Garry's Mod. A recipe says which folders it gives (`readonly-folders`, `readwrite-folders`, `temp-folders`, see [Recipes](recipe.md#folders)); the recipe's Edit page says what each is filled with and which plans can use it. A shared folder keeps its own access: a read-only one stays read-only, also when a recipe asks for a folder it writes to. Apps and servers that get a shared folder go on its machine (Docker and Wings only give a container folders on their own machine): to use a network folder on another machine, add it there too and share it from there. A shared folder can't be removed while something uses it.

Game servers get them through Wings: gmAdmin's agent puts each shared folder at `/var/lib/pelican/shared/sf-<id>` (a read-only bind when it's read-only) and the temporary folders under `/var/lib/pelican/temp`, and Wings is allowed to mount from there (`allowed_mounts`, `BlockBaseDirMount: false` in its config). Machines joined before this keep their Wings config: add those two lines to theirs.

## The assistant

**Host area → Assistant** turns on an AI that answers questions in the panel (**Ask** in the top bar) and can offer changes the person makes with **Do it**.

- **The AI.** Ollama on your own machine is the default: free, and questions never leave the machine. Its address is filled in (`http://127.0.0.1:11434`) and it needs no key. When Ollama isn't there, **Install Ollama** installs it as an app (with gmAdmin's agent first if it's missing), and picks a model for this machine: it times a small model, tries a few popular kinds that can use tools (each at the biggest size that still writes about 15 words a second, and the next size up, within about half the free memory), asks each a few questions where it has to use gmAdmin's tools, and keeps the one that gets them right; the others are deleted. The page says what it picked and why ("Picked qwen2.5:1.5b: it used gmAdmin's tools right in 3 of 3 questions…"). **Download another model** takes any name from Ollama's model list. The other providers: Anthropic (Claude), OpenAI, OpenRouter, or another OpenAI-compatible API (give its address); give the API key, it stays on this machine. **Test it** always works and says what's missing (an address that doesn't answer, no model, no key). Small local models sometimes write a change as text (`{"name": "offer_install_mod", …}`) instead of using the tool: gmAdmin treats an answer that is nothing but such calls as the real thing (an argument under another name, like `name` for `id`, is matched to the one the tool misses), so it never shows as the answer.
- **Who can use it:** off, only the host, or everyone with an account. "It can make changes, after asking": it shows a card with what it will do, and only does it after **Do it**, with that person's own permissions. "It can read servers' consoles and settings": they are sent to the provider with the question.
- **Cost:** free questions a day per account, then credits per question, and whether people without enough credits must wait until tomorrow or may ask anyway. 0 credits per question makes it free and unlimited. A shop plan sets its assistant questions a month (empty: unlimited), and an option can make them unlimited. The host's own questions aren't counted.
- **Use:** questions this month, changes made, and about what it cost at the provider.
- Every answer says it might not be perfect. Changes made with it show in the server's action log with "(with the assistant)".

## Your website, or a page about gmAdmin

With hosting on, visitors at gmAdmin's address get the host's website (Host area → Website pages). Before the host writes anything, its Home page already says something real: what people get, how it works, the games (only when there are some) and the plans (only when the shop has some). Pages are written with blocks (headings, text, pictures, buttons, cards, the pricing, the games), in HTML or in BBCode.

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
| `GET /users/:id/pools`, `POST /users/:id/pools` | An account's pools (one per node); give one free: `{ nodeId, productId? or memory, disk, cpu, servers, ports, endsAt?, sql?, make?: [{ kind: 'server' \| 'app', … }] }` (made in it right away; nothing is given when one can't be made). |
| `GET/PATCH/DELETE /pools/:id` | One pool, with its ports and owner: change its size, name, end; end it (what's in it is deleted). |
| `POST /pools/:id/ports`, `DELETE /pools/:id/ports/free`, `PUT /pools/:id/own-ip` | Give ports (`{ count }` or `{ ports: [19132] }`), take back the free ones, give or take its own IP (`{ ip }`). |
| `GET /pools/:id/location`, `POST /pools/:id/move` | Where it can move; move it (`{ nodeId }`). |
| `GET/PUT /nodes/:id/ips` | A node's IPs: `{ ip, alias?, whole? }`. |
| `POST /servers/:id/transfer`, `/apps/:id/transfer`, `/pools/:id/transfer` | `{ to, keepAdmin? }`: given at once. |
| `GET /shop`, `POST/PUT /shop/products(/:id)`, `GET /shop/orders`, `POST /shop/orders/:id/refund`, `POST /shop/subs/:id/cancel`, `GET/POST /shop/coupons` | The shop, as on its pages. |
| `GET /accounts/:id/billing`, `POST /accounts/:id/credits` | An account's wallet, plans and orders; give or take credits (`{ amount }`). |
| `POST /apps` | An app for an account (`userId`, `storeId` or `recipeId`, `poolId?`, `memory?`, `disk?`). |
| `GET /roles`, `POST /roles`, `PUT/DELETE /roles/:id` | Roles: `{ name, color, perms, forNew, discordRole, wpRoles }`. |
| `GET/PUT /users/:id/roles`, `POST/DELETE /users/:id/roles/:roleId` | An account's roles (by id or name). |

**Client API** (`/api/client`, keys from an account's Account page, acts as that account): `GET /servers`, `POST /servers`, `GET /servers/:id`, `GET /servers/:id/stats`, `PATCH /servers/:id`, `POST /servers/:id/power` (`{ action: start | stop | restart }`, through gmAdmin like the panel's buttons), `POST /servers/:id/reinstall`, `DELETE /servers/:id`, `GET /games`.

## Webhooks

gmAdmin POSTs `{ event, timestamp, data }` to each webhook for the events it listens to: `server.created`, `server.installed`, `server.install_failed`, `server.updated`, `server.deleted`, `server.suspended`, `server.unsuspended`, `server.started`, `server.stopped`, `server.transferred`, `user.created`, `user.updated`, `user.deleted`, `pool.created`, `pool.changed`, `pool.ended`, `pool.transferred`, `pool.moved`, `shop.paid`, `shop.renewed`, `shop.changed`, `shop.failed`, `shop.cancelled`, `shop.refunded`, `shop.credits`, `app.installed`, `app.install_failed`, `app.transferred`, `role.changed` (and `test`).

Each request has `X-GmAdmin-Event` and `X-GmAdmin-Signature: sha256=<HMAC-SHA256 of the body with the webhook's secret>`. Check it before trusting the request:

```js
const expected = 'sha256=' + crypto.createHmac('sha256', SECRET).update(rawBody).digest('hex');
if (!crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(req.headers['x-gmadmin-signature']))) return reject();
```

## Not there yet

- SFTP logins (Wings has SFTP, gmAdmin doesn't hand out logins yet): use the Files page.
- Backups of game servers (apps have them).
- Workshop for Steam games other than Garry's Mod: each of them installs Workshop items its own way, so gmAdmin only does it where it knows how.

## How players reach a server: its Address page

Every server on a node has an **Address** page (its owner and the host):

- **Players connect to**: the name, playit's address or the node's address and port.
- **Ports**: its allocations (IP:port, the IP's alias, notes only for the owner). The **primary** is the game's port
  (SERVER_PORT); the others go to plugins (voice chat, a web map). **Add a port from the pool** takes the pool's next
  free one; a number is never typed in. **Make primary** and **Remove**; changing them restarts the server.
- **From anywhere:** the local network, **the node's address** (port forwarding: the router is asked with UPnP /
  NAT-PMP; on a machine whose public IP is its own, like a VPS, nothing is forwarded), **playit.gg** (a tunnel per
  port; keeps its address when the pool moves) or a way an extension adds. Cloudflare Tunnel is for web pages, so it
  isn't offered for games. The host decides which ways each machine offers.
- **Name:** a name on one of the host's domains, or the owner's own domain. **Settings → Domains** holds the host's
  domains with a Cloudflare API token each ("Edit zone DNS" for that domain, and "Cloudflare Tunnel: Edit" for its
  account to use Cloudflare Tunnel), who may use them (everyone, only the host, accounts with certain plans) and what
  names start with. gmAdmin makes the DNS records (an A record to the machine, or a CNAME to the playit address; for
  Minecraft also an SRV record) and removes them when the name changes or the server goes.
- **Its port taken**: when something outside gmAdmin uses a stopped server's game port on its node, its Dashboard,
  Home and Host area → Overview say so. Its port isn't changed by itself.

**Apps** have the same page, with **Cloudflare Tunnel** (free, with a name on the host's Cloudflare domain: HTTPS,
nothing to open; one tunnel per node, run by Cloudflare's own cloudflared) and **a web address with HTTPS**. An app in
a pool gets its pool's free ports.

**Settings → Reach gmAdmin from anywhere**: a secure address made on playit.gg (gmAdmin finds it), Cloudflare Tunnel
(a name on the host's Cloudflare domain) or an extension's way. It becomes the address people get (sign-in on
websites, emails, payment pages and webhooks); nodes keep using the address above it.

**Host area → Sharing online** still shares any port or game server by hand. See
[Apps and your home server](apps.md#sharing-online-playitgg-and-port-forwarding).

## Support

**Settings → Support:** where accounts get help (a link like a Discord invite, or an email). Accounts see it as
**Support** in their menu and on error messages ("For help, contact the host: …"). Without one, accounts get no
Support link. gmAdmin's GitHub is only shown to the host (Support in the host's menu, and when gmAdmin itself crashes).
