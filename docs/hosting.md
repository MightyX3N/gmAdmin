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

**Node classes.** Every node is in a node class (the first is Standard; rename it, like Basic). A server goes on a class and gmAdmin picks the node in it, so stronger machines go in their own class (like Premium) that accounts buy access to (see [Pricing](#pricing-one-pool-per-account-payments-and-node-classes)). Classes are made, renamed and deleted (when empty) on the Nodes page or in Pricing; a node's class is set on its page.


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
- **Anyone can sign up** puts "Create an account" on the login page. New accounts get the **pool for new accounts**. Change an account's pool (a tier, or its own size), its node classes, or whether it can make servers, in its editor (Host area → Accounts & hosting → Edit), next to its **Email** (with **Email checked**: you know it's theirs, so they don't need the link). See below.
- An account owns the servers it makes: it gets every permission on them, can change their node settings within its pool, reinstall and remove them. It only sees its own servers (and the ones you give it access to).
- Accounts make API keys for their own servers on their **Account** page.

With hosting off, only admins with all permissions make servers, and the API is off.

## Pricing: one pool per account, payments and node classes

Every account has **one pool**: the RAM, storage, CPU, ports and number of servers and apps all its servers and apps share (storage, ports and the number always count; RAM and CPU while a server runs; apps always run). **Add server** shows it on top (**Your pool**, with **Upgrade**) and makes servers and apps from it: there is nothing else to pick. How an account gets a bigger pool is set in **Host area → Pricing**:

- **An upgrade path**: tiers in order (like Free, then Tier 2 for 100 credits a month, Tier 3 for 500…), each a pool size. Accounts start on the **first tier**, which costs nothing. A tier has a price per hour, day, week, month and/or year (leave a period empty to not offer it), can have a **time limit** (like 2 hours a day, counted while a server runs; it resets every day, week or month, see Free servers below) and can be **locked** (the owner can only start, stop and restart, and manage admins, the allowlist and bans: no console, files, plugins or settings). Accounts **Upgrade** or **Downgrade** on the billing site (Paymenter, see Payments): the new tier is paid now, less what was left of the old one; a downgrade only works when everything fits in the smaller pool.
- **Per unit**: a price per GB of RAM, per GB of storage, per CPU core, per server or app and per extra port, for one period. Every account has the **free pool**; it picks a bigger size with sliders on the billing site (up to the **biggest pool**), and pays for what is above the free pool. Changing it pays the difference for the rest of the period.
- **Its own size**: the host sets an account's size in its editor (nothing to pay). Before there are tiers, accounts have the size they got when they were made (the pool for new accounts).
- **Node classes** (Pricing → Node classes): a class without a price is included for everyone; one with a price (like Premium, 200 a month) is bought by the account (on the billing site) or given by the host (ticked in its editor). New servers go on the first class an account has; Add server lets it pick another one it has. Each server (Node settings) and app (Settings) then has **Move to <class> nodes**: it stops, its files move (servers: Wings' own server transfer from node to node; apps: the old machine's agent sends everything to the new machine's agent), and it starts there. A server's address port can change. Something using a shared folder of the host, or (apps) a network folder, can't move. A server moving to gmAdmin's own machine is sent through gmAdmin's address (its Wings only listens on the machine).
- **Payments** (Host area → Payments): prices in Pricing are in credits, but gmAdmin doesn't take money or keep credits itself. **Install Paymenter** puts [Paymenter](https://paymenter.org) (free billing software, MIT) on a node as a host server and connects it: it takes the payments (card, PayPal and many more through Paymenter's own gateway extensions, turned on in Paymenter's admin), keeps everyone's credits, makes invoices and renews what people bought. gmAdmin gives it its own look (the **gmadmin** theme) and **Sign in with gmAdmin**: people who open the billing site are signed in by themselves (Paymenter's own login is still at `/login?local`, for its admin). gmAdmin keeps Paymenter's products in step with Pricing (tiers with a plan per period, per-unit sizes with sliders, node classes, test pools), and Paymenter tells gmAdmin when something is paid, changed, not paid (its servers stop), paid again or ended (back to the first tier). Credits in Paymenter are money × the rate set at install (credits for 1 of the currency). **Copy what accounts have now** turns credits accounts had in gmAdmin into Paymenter credits and paid tiers and classes into Paymenter services that renew on the same day. **Stop using Paymenter**: nothing can be bought any more, what people paid for runs until its period ends. Without Paymenter the prices are still saved but nothing can be bought, unless something else uses the API below (another billing system, or an extension).
- **Accounts** see a short **Credits & billing** page: their pool with **Upgrade** (opens the checkout on the billing site), their other pools, their credits with **Add credits**, **Invoices** and **What renews** (all on the billing site). The credits in the top bar come from Paymenter.
- **The Ko-fi extension** (in Paymenter, ticked at install; its settings and verification token are in Paymenter → Extensions → Ko-fi): Ko-fi's webhook (`<billing site>/extensions/kofi/webhook`, the address is on the Payments page) adds credits for donations and shop items, and membership tiers ("Ko-fi tier = product") give that product while they run. The account is found by its email, its linked Discord or an account code (like `GM-7K2Q`) in the Ko-fi message, in the order set there. Payments it can't match wait in Paymenter → Ko-fi payments, where the admin gives them to an account.
- Updating to this from plans: plans and what accounts paid for are removed; accounts start on the first tier, and their servers stay.
- **Free servers** (Host area → Free servers): the first tier, where accounts start at no cost. The host can ask for a checked email before an account makes a server on it (only while gmAdmin can send the link: without a mail server set it doesn't stop anyone, and the host can tick Email checked on an account), remove its servers not started for some days, and say how a tier's time limit counts: only while a server runs, or while one exists, with unused time reset or carried over (up to a limit). When the time is used up, servers stop until it resets.
- **Sharing** (top right → Shared with others): an account invites another account (by name or email) to use and manage some of its servers, make new servers from its pool, delete its servers, see its billing, or invite others. The invited account accepts on the same page.
- **Email**: accounts add their email in Your account → Email. With a mail server set in Host area → Settings → Email, they get a link to check it.
- **The website**: the Plans & pricing block (`[plans]`, `<gm-plans></gm-plans>`) lists the tiers that aren't hidden (or the prices per unit), and the node classes with a price.

The application API can do the same as the host: `POST /accounts/:id/credits` (`{ amount, what?, ref? }`: adds or takes Paymenter credits), `PUT /accounts/:id/pool` (`{ tierId }` given by the host, `{ own: { memory, disk, cpu, ports, servers } }`, or `{ free: true }`), `PUT /accounts/:id/classes` (`{ classId, on }`), `GET /accounts/:id/billing`, `GET /pricing`. A billing system (Paymenter's gmAdmin extension uses these) calls `POST /billing/event` with `{ event: 'create' | 'upgrade' | 'suspend' | 'unsuspend' | 'terminate', user: { uuid }, service: { id, what, properties } }`, where `what` is `tier:<id>`, `units`, `class:<id>` or `test`, and `POST /billing/find` (`{ email?, discordId?, code? }`) to find the account a payment is from.

## More pools: test pools, pools given by the host, transfers

An account can have more pools than its own one. **Add server** (and a new app) has a **Pool** list when it has more than one; each server and app page has a pool card saying where it is.

- **Test pool** (Host area → Pricing → Test pool): an account asks for a short test (**Ask for a test pool** on Credits & billing): how much RAM, storage, CPU and how many servers and apps, for how many days (up to the host's limits). The host accepts or changes it (Host area → Accounts & hosting → Test pools), or it is accepted by itself (off, or up to a small size). It can be free or cost credits per day it runs (paid on the billing site, so only with Paymenter). Servers and apps made in it are deleted when it ends, unless they are moved to the account's own pool first (**Move to your pool**: it fits, or the page says which tier it needs and upgrades first). One moved into the test pool keeps its place in the account's own pool and goes back at its old size when the test ends. An account can ask again after a number of days the host sets.
- **Given pools** (account editor → Pool → Give a pool): a pool the host gives an account, with its size, node class, an end date (or none), and a price and period (or free). It renews on the billing site like a tier; a warning goes out by email a day and an hour before it ends. The host can make servers and apps in it right away (the application API too).
- **Transfers**: a server, an app, an extra pool or a whole account's own pool can be given to another account (**Transfer** on its page). The other account accepts it (in **Shared with you**), into one of its pools; when it doesn't fit, the sender can pay the upgrade it needs with their credits (given back if the transfer is dropped). **Keep me as admin** keeps the sender as an admin of it. The host's transfers are accepted at once.

## Host servers

**Host area → Host servers** (permission **Host servers**): game servers and apps that belong to the host itself, not to an account and not counted in any pool: the website, the billing site, the assistant's Ollama. **Add a host server** makes one (the same as Add server, with **Make host server** and who may help: each helper gets all of it, its console and files, or only a look). gmAdmin's own ones (the assistant's Ollama, the billing site) say **Used by …** and can't be deleted; others ask for their name to be typed before they are deleted. Existing servers and apps can be **adopted** as host servers. Host servers aren't on Home or in the server menu, for the host either: they are here. Someone the host gave one to sees that one on their Home, marked **Host server**.

## Roles

**Host area → Roles**: what people may do. Every account has one or more roles; together they give everything each one gives. **Owner** (everything; **Give to someone else** moves it), **Admin** (all of the host area) and **User** (every new account: make servers and apps in their pool, ask for a test pool, use the assistant) are there from the start; **Add a role** makes more.

- A role gives parts of the host area (Overview, Host servers, Nodes, Library and recipes, Accounts, Roles, Pricing, Payments, Website pages, Settings), things on **every** server (console, players and bans, files, settings, start and stop), and their own things. The host area shows only the parts someone's roles give, and the API refuses the rest.
- **Given to new accounts** gives it to every new account.
- **Elsewhere**: a role's **Discord role** (Host area → Roles → Discord: your Discord server and a bot token, kept like a password) is given and taken in Discord for accounts linked to Discord; its **WordPress roles** (several can be picked) are given and taken on WordPress host servers with **Roles in step** on. Only the WordPress roles some gmAdmin role gives are touched; others stay as they are.
- An account's roles are on the **Overview** tab of its editor (Host area → Accounts & hosting → an account). The editor's tabs: Overview (roles, name, email, password, log out everywhere), Pool, Node classes, Servers & apps, Billing, Linked.

## Sign in with gmAdmin

gmAdmin is an OpenID Connect provider (the [oidc-provider](https://github.com/panva/node-oidc-provider) library, MIT) at `<gmAdmin's address>/oidc`, so other sites the host runs sign people in with their gmAdmin account. gmAdmin adds the sites itself when it sets one up (the WordPress recipe's **Sign in with gmAdmin**). The first time someone uses it on a site they see **Sign in to <site>** (with their name and roles) and **Continue**; after that it goes through by itself. Not logged in to gmAdmin: its login comes first. A site gets the account's name, email and roles (`roles`, and `wp_roles`: the WordPress roles they give). Its secrets and gmAdmin's signing key stay in gmAdmin's settings.

## WordPress

The **WordPress** recipe (Add server → Apps → Ready-made, or Host area → Host servers → Add → Apps) installs WordPress with its database and does its setup: the site title, the language, the admin account and the address (no setup screen). As a **host server** it has a **Host only** part:

- **Sign in with gmAdmin**: a "Sign in with gmAdmin" button on WordPress's login (the OpenID Connect Generic Client plugin from wordpress.org, GPL, set up by gmAdmin). The first time someone uses it they get a WordPress account, linked to their gmAdmin account.
- **Roles in step**: see Roles above.
- **Accounts made in WordPress come to gmAdmin**: someone who signs up on the website gets a gmAdmin account with the roles new accounts get (matched by email when there is one already).
- **It is the main website**: the address is your domain itself (and www); gmAdmin stays on its own address.

gmAdmin's own small plugin ("gmAdmin", in the site's plugins) does the roles and accounts; what gmAdmin and the site send each other is signed with a secret each site gets. When an account adds the recipe it has no host-only part (and gmAdmin refuses those settings from accounts). The app's page shows the setup while it runs (**Setting up WordPress**, with the step); if it stops, it says why, with **Try again** (the steps can run twice). Opening the site before the setup is done shows WordPress's own setup screen. Recipes can have host-only parts of their own: see [Recipes](recipe.md#settings-and-setup-steps).

## Shared folders

**Host area → Shared folders**: folders on a machine (one of its own folders, or one of its network folders) that recipes give to apps and game servers, **read-only** (the default: nothing in it can be changed, added or deleted by them) or **read and write**. Media for Jellyfin, a modpack for Minecraft servers, maps or content for Garry's Mod. A recipe says which folders it gives (`readonly-folders`, `readwrite-folders`, `temp-folders`, see [Recipes](recipe.md#folders)); the recipe's Edit page says what each is filled with and which tiers can use it. A shared folder keeps its own access: a read-only one stays read-only, also when a recipe asks for a folder it writes to. Apps and servers that get a shared folder go on its machine (Docker and Wings only give a container folders on their own machine): to use a network folder on another machine, add it there too and share it from there. A shared folder can't be removed while something uses it.

Game servers get them through Wings: gmAdmin's agent puts each shared folder at `/var/lib/pelican/shared/sf-<id>` (a read-only bind when it's read-only) and the temporary folders under `/var/lib/pelican/temp`, and Wings is allowed to mount from there (`allowed_mounts`, `BlockBaseDirMount: false` in its config). Machines joined before this keep their Wings config: add those two lines to theirs.

## The assistant

**Host area → Assistant** turns on an AI that answers questions in the panel (**Ask** in the top bar) and can offer changes the person makes with **Do it**.

- **The AI.** Ollama on your own machine is the default: free, and questions never leave the machine. Its address is filled in (`http://127.0.0.1:11434`) and it needs no key. When Ollama isn't there, **Install Ollama** installs it as an app (with gmAdmin's agent first if it's missing), and picks a model for this machine: it times a small model, tries a few popular kinds that can use tools (each at the biggest size that still writes about 15 words a second, and the next size up, within about half the free memory), asks each a few questions where it has to use gmAdmin's tools, and keeps the one that gets them right; the others are deleted. The page says what it picked and why ("Picked qwen2.5:1.5b: it used gmAdmin's tools right in 3 of 3 questions…"). **Download another model** takes any name from Ollama's model list. The other providers: Anthropic (Claude), OpenAI, OpenRouter, or another OpenAI-compatible API (give its address); give the API key, it stays on this machine. **Test it** always works and says what's missing (an address that doesn't answer, no model, no key).
- **Who can use it:** off, only the host, or everyone with an account. "It can make changes, after asking": it shows a card with what it will do, and only does it after **Do it**, with that person's own permissions. "It can read servers' consoles and settings": they are sent to the provider with the question.
- **Cost:** free questions a day per account, then credits per question, and whether people without enough credits must wait until tomorrow or may ask anyway. 0 credits per question makes it free and unlimited. **Per tier** changes this for accounts on that tier (included or not, free questions or unlimited, credits after). The host's own questions aren't counted.
- **Use:** questions this month, changes made, and about what it cost at the provider.
- Every answer says it might not be perfect. Changes made with it show in the server's action log with "(with the assistant)".

## Your website, or a page about gmAdmin

With hosting on, visitors at gmAdmin's address get the host's website (Host area → Website pages). Before the host writes anything, its Home page already says something real: what people get, how it works, the games (only when there are some) and the pricing (only when there are tiers or prices per unit; "See pricing" goes to them). Pages are written with blocks (headings, text, pictures, buttons, cards, the pricing, the games), in HTML or in BBCode.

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
| `GET /users/:id/pools`, `POST /users/:id/pools` | An account's extra pools; give one: `{ label, memory, disk, cpu, servers, ports, groupId?, endsAt?, price?, period?, externalId?, make?: [{ kind: 'server' \| 'app', … }] }` (made in it right away; nothing is given when one can't be made). |
| `GET/PATCH/DELETE /pools/:id`, `GET /pools/external/:externalId` | One pool: change its size, end, price; end it (items made in it are deleted, moved ones go back). |
| `POST /users/:id/pools/:poolId/make` | Make a server or app in a pool. |
| `GET /test-requests`, `POST /test-requests/:id` | Test pools asked for; `{ decision: 'accept' \| 'refuse', change? }`. |
| `POST /servers/:id/transfer`, `/apps/:id/transfer`, `/pools/:id/transfer`, `/users/:id/pool/transfer` | `{ to, keepAdmin? }`: given at once. |
| `POST /apps` | An app for an account (`userId`, `storeId` or `recipeId`, `poolId?`, `memory?`, `disk?`). |
| `GET /roles`, `POST /roles`, `PUT/DELETE /roles/:id` | Roles: `{ name, color, perms, forNew, discordRole, wpRoles }`. |
| `GET/PUT /users/:id/roles`, `POST/DELETE /users/:id/roles/:roleId` | An account's roles (by id or name). |

**Client API** (`/api/client`, keys from an account's Account page, acts as that account): `GET /servers`, `POST /servers`, `GET /servers/:id`, `GET /servers/:id/stats`, `PATCH /servers/:id`, `POST /servers/:id/power` (`{ action: start | stop | restart }`, through gmAdmin like the panel's buttons), `POST /servers/:id/reinstall`, `DELETE /servers/:id`, `GET /games`.

## Webhooks

gmAdmin POSTs `{ event, timestamp, data }` to each webhook for the events it listens to: `server.created`, `server.installed`, `server.install_failed`, `server.updated`, `server.deleted`, `server.suspended`, `server.unsuspended`, `server.started`, `server.stopped`, `server.transferred`, `user.created`, `user.updated`, `user.deleted`, `pool.created`, `pool.changed`, `pool.ended`, `pool.transferred`, `app.installed`, `app.install_failed`, `app.transferred`, `role.changed` (and `test`).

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
  host, accounts on certain tiers) and what names start with. gmAdmin makes the DNS records (an A record to the
  machine, or a CNAME to the playit address; for Minecraft also an SRV record so players type only the name) and
  removes them when the name changes or the server goes. An own domain is checked to point to the machine, and the
  page says which records to make.

**Host area → Sharing online** still shares any port or game server by hand. See
[Apps and your home server](apps.md#sharing-online-playitgg-and-port-forwarding).

## Support

**Settings → Support:** where accounts get help (a link like a Discord invite, or an email). Accounts see it as
**Support** in their menu and on error messages ("For help, contact the host: …"). Without one, accounts get no
Support link. gmAdmin's GitHub is only shown to the host (Support in the host's menu, and when gmAdmin itself crashes).
