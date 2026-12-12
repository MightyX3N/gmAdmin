# Apps and your home server

gmAdmin also runs **apps**: Jellyfin, Nextcloud, Immich, Vaultwarden, Home Assistant and hundreds more, from the
[Runtipi](https://github.com/runtipi/runtipi-appstore) and [CasaOS](https://github.com/IceWhaleTech/CasaOS-AppStore)
app stores, or any `docker-compose.yml` of your own. With network folders for the big files (SMB shares on a NAS, a PC or a server), gmAdmin is a home server
(NAS-like system) as well as a game server panel: one panel for both.

- [How it works](#how-it-works)
- [Adding an app](#adding-an-app)
- [An app's pages](#an-apps-pages)
- [Network folders](#network-folders)
- [Backups](#backups)
- [Updates you can undo](#updates-you-can-undo)
- [How people reach an app](#how-people-reach-an-app)
- [Sharing online: playit.gg and port forwarding](#sharing-online-playitgg-and-port-forwarding)
- [Apps for accounts (hosting)](#apps-for-accounts-hosting)
- [Moving from ZeroOS](#moving-from-zeroos)
- [The command line](#the-command-line)
- [Where things are](#where-things-are)

## How it works

Apps are run by **gmAdmin's agent** (`gmadmin-agent`, in [`agent/`](../agent) of this repository). It runs on the
machine itself as a system service, next to Docker, because it does things a container can't do well: it mounts network
folders before Docker starts apps at boot, and gives apps their own address on the home network. `install.sh` installs
it; machines that join with the command from **Host area → Nodes** get it too.

**Installed gmAdmin with its `docker-compose.yml` instead?** Then the agent isn't there yet: the Apps tab, Network folders,
Sharing online, Import from ZeroOS and the first setup show **Install the agent**. gmAdmin installs it through Docker
(a root helper in its container, `scripts/docker/agent-installer.js`, runs a short-lived container from gmAdmin's own
image): it copies the agent and the `gmadmin` command onto the machine, installs what network folders need (Debian/Ubuntu),
and starts the agent as the same systemd service `install.sh` makes. On a machine without systemd the agent runs in
its own always-restarting container (`gmadmin-agent`) that works on the machine itself. Accounts that aren't the host
see "Ask the host to install gmAdmin's agent".

The agent stays the same version as gmAdmin: whenever gmAdmin starts (after an update too, however it was updated), the same helper compares the agent on the machine with the one in gmAdmin's image and, when they differ, copies it over and restarts it (apps keep running). How it went is in `/data/.agent-installer.log`. `gmadmin update` (install.sh installs) does the same.

- Every app runs from its **docker-compose file as written** (`docker compose up -d`), in its own Compose project.
  gmAdmin adds only what it needs next to it: a label, the folders you picked, the app's address, its limits.
- gmAdmin speaks to the agent over its API (`127.0.0.1:40121` on gmAdmin's own machine, port 40121 on others) with
  a key: `/etc/gmadmin/agent.token` on the machine, kept with the node in gmAdmin.
- An app is not a game server: it has no console or players, and Docker keeps it running by its own restart rules.

## Adding an app

**Add server → Apps**, pick an app, then:

- **Name** and **Node** (the machine it runs on).
- **Use the GPU** (the host, on a machine with one): for transcoding.
- **Its settings**: what the app asks for (passwords and keys it needs are made for you when left empty).
- **Network folders** (the host): where it finds films, photos... Big files stay in network folders; the app's own
  data (settings, database) stays on the machine's SSD.
- **Ports already used on this machine**: when a port the app publishes is taken, it shows before Install with what
  uses it and a free port filled in. Only that number changes in the compose file; Install can't be clicked while a
  port is taken.
- **Reached from**: the local network, playit.gg, port forwarding, or a web address with HTTPS (only the ways its machine offers: the host sets them per node)
  ([below](#how-people-reach-an-app)).
- **Nodes** (accounts with more than one node class): which class's machines it goes on. It comes out of the
  account's pool, shown on top.

The host can also **paste a docker-compose.yml** (Host area → Library → Apps): gmAdmin checks it and shows what it
runs; you give it a name and say which port is its page, and whether **Accounts can add it**. **Add to the Library**
only adds it: nothing is installed. It shows under **Library → Apps → Your own apps** (turn it on or off for accounts,
or remove it) and in **Add server → Apps**, listed by name with the stores' apps, where it is installed like them (its
`${SETTINGS}`, taken ports and how it is reached are asked then). A compose file can do anything on the machine, so only
the host can add one; the file itself isn't shown to accounts.

**App recipes** (Ready-made, next to your own apps) set a store app up a certain way. gmAdmin's own: **Jellyfin with
your media** gives Jellyfin `Films`, `Series` and `Music` read-only, each one of your **shared folders** (Host area →
Shared folders; one named like it is picked first) or a new folder of its own (filled on its Files page under
`folders/`; you, the host, can also pick any folder on the machine), plus a temporary folder for its transcodes
(emptied every start, not backed up). Then it does Jellyfin's first-time setup through its API: the admin you give,
the language, and the three libraries. The setup runs after the install; its result is in the activity log. Accounts
can add it too (their folders are your shared folders or their own, never the rest of your machine). App recipes are
YAML files like game recipes (`app:` instead of `game:`), see [recipe.md](recipe.md#folders).

The host decides which store apps accounts can add: **Host area → Library → Apps → Turn on**.

## An app's pages

| Page | What it has |
| --- | --- |
| Dashboard | CPU, RAM, storage (against its limits), GPU, an update when there is one, its containers, backups |
| Logs | what its containers write, as it comes |
| Files | its own folder, and its network folders (`Network - Films`), in the same file manager as servers have |
| Address | its own address at home, and how people reach it from anywhere |
| Backups & updates | updates with undo, backups, putting a backup back |
| Admins | who else can manage it, and what each may do |
| Settings | name, GPU, network folders, its compose file (your own apps), removing it |

App permissions: open it, start/stop/restart, see its logs, see and change its files, change its settings and
address, backups and updates. The owner (and the host) has them all.

**Database** (beside Open, on apps that have a MariaDB, MySQL or PostgreSQL part, for those who may change the
app's settings): opens [Adminer](https://www.adminer.org) (Apache-2.0 or GPL-2.0, the official `adminer` image) in
a new tab, already signed in to the app's database. The agent starts Adminer only then, in its own container on the
database's network (no port on the machine), signs in itself with what the database was started with
(`MARIADB_ROOT_PASSWORD`/`MYSQL_ROOT_PASSWORD`, else the app's user; `POSTGRES_USER`/`POSTGRES_PASSWORD`; `_FILE`
variants too), and gmAdmin passes the tab on to it at `/gmadmin/apps/<id>/database/`, so the password never reaches
the browser. Adminer stops after half an hour unused, and when the app stops or is removed.

A recipe's setup after an app installs (WordPress) shows on its Dashboard while it runs, and if it stops, why, with
**Try again**.

## Apps like games

Apps get what game servers have:
- **Console**: what the app prints, live, and a line that runs a command inside its container (as the app's own user; it goes in History). Apps with more than one part show them together; pick one to see only it.
- **Files → logs**: everything its console printed, one file a day, read-only, kept 14 days (Settings → Logs: 1 to 30). It counts in the pool's disk.
- **Players** (Settings → Players turns it on): who signed in to the app with gmAdmin, an **allow list** (on or off) and **bans** (with a reason and for how long). Enforced at **Sign in with gmAdmin**, or the app (its plugin, an extension) asks `GET /api/apps/<id>/players/allowed?id=<name or email>` with the app's key (`Authorization: Bearer gma_…`, made on Settings → Players). When nothing checks the lists, the page says so.
- **History**: starts and stops (also ones nobody asked for: "Stopped unexpectedly"), changes, commands, sign-ins and bans, and who did each.
- **Discord**: a status message kept up to date, alerts when it stops unexpectedly or runs again, its logs in a channel (off by default), and more from extensions. With the host's Discord bot (Host area → Roles → Discord) or the owner's own bot (its token is kept like a password).

## Network folders

**Host area → Network folders → Add a network folder**: computers on your network that share folders (SMB) are
found by themselves (a NAS, a Windows PC, a Linux server...), by name. Pick one, log in when it asks, and pick its
folder; **Not in the list? Type its address** for one that isn't found. gmAdmin mounts it under
`/mnt/gmadmin/<name>`. The machine's kernel needs SMB (cifs) support; when it has none, adding says so.

- Shares are connected **before Docker starts apps at boot** (`gmadmin-nas.service`, ordered before `docker`). When a
  share comes back after being away, the apps that use it are started again; an app waiting for its network folder says so.
- The folder picker (when adding an app, on its Settings page, for backups) browses this machine and the network folders.
- "Show shares as folders on the Files pages of apps that use them" puts an app's network folders on its Files page.

## Backups

**Host area → Network folders → Backups of apps**: where (a network folder, usually), every night or every week at
an hour, how many to keep per app, and whether new apps are backed up by themselves.

- A backup holds the app's own data, its compose file and its settings. Its network folders aren't in it: they are
  there already.
- **Put back** (on the app's Backups & updates page) can be undone for a week.
- Backups can be downloaded (`.tar.gz`).
- A removed app can be brought back from its backups, on this machine or a new one; its network folders are found again
  by the share's name.

## Updates you can undo

An app stays on its version until you update it. **Update** copies the app's own data first; if the new version
doesn't start, the old one comes back by itself. The last update can be **undone for a week**. "Check for newer builds
of the same version too" looks for newer images published under the same tag (`:latest`); nothing updates by itself.

## How people reach an app

- **Local network**: the app gets **its own address from your router** (a macvlan network, `zeroos-lan`), the same every
  time, so phones and TVs find it like any device. This needs the machine on a network cable. Off: it uses the
  machine's address and a port.
- **Local network** (as the way): nobody outside the local network can reach it.
- **playit.gg**: from anywhere, nothing to set up in your router. gmAdmin makes the tunnels before the app starts.
- **Port forwarding**: from anywhere on your own internet address. gmAdmin asks your router (UPnP or NAT-PMP) to
  forward the ports, asks again every 20 minutes, and closes them when they aren't needed; a router that doesn't
  answer gets a line saying what to set up in it.
- **A web address with HTTPS**: its **Name** is a name on one of the host's domains (gmAdmin makes the DNS record
  through Cloudflare: Settings → Domains) or your own domain (checked that it points here; the page says which record
  to make). gmAdmin runs [Caddy](https://caddyserver.com) (Apache-2.0, `gmadmin-proxy`) on ports 80 and 443, which
  gets the certificate from Let's Encrypt; the router is asked to forward 80 and 443.

The host decides which of these each machine offers (Host area → Nodes → a node); ones turned off aren't offered.

**Ports** (Address page): each port the app publishes can get another number, ports can be added (a part of the app
and its port inside) and taken off. A taken number says what has it (another app, a game server, or a part of gmAdmin:
gmAdmin, its agent, Wings), and a free one is filled in. Your own compose file is changed itself (what Compose file
shows); a store app keeps the store's file next to it (`docker-compose.yml.orig`) and the changes are made again on
each update. An app on the machine's own network (`network_mode: host`) opens its ports itself: when one is taken it
doesn't start, and says what has the port.

The app is told its address before it starts: in the settings of its compose file that hold it, and as
`${GMADMIN_ADDRESS}`, `${GMADMIN_HOST}`, `${GMADMIN_PORT}`, `${GMADMIN_HOME_ADDRESS}` and `${GMADMIN_ADDRESS_<port>}`
(the `ZEROOS_` names work too).

## Sharing online: playit.gg and port forwarding

**Host area → Sharing online**:

- **playit.gg**: connect your account (free) with **Connect playit.gg**, or paste an agent secret key. gmAdmin runs
  playit's own agent on the machine.
- **Shared now**: every tunnel, with its address.
- **Share any port**: a game server here (all of its ports), or any port of the machine (a game on another computer
  at home, say), through playit.gg.
- **Port forwarding**: whether your router answers UPnP / NAT-PMP, the ports it forwards to this machine, and forwarding
  a port (or a game server's ports) yourself.

## Apps for accounts (hosting)

An account's app comes out of its pool ("Your pool" on Add server, see [Pricing](hosting.md#pricing-one-pool-per-account-payments-and-node-classes)),
like its servers: it counts as one of its servers and apps, always running, with the RAM and storage it asks for, or
what is left of the pool. Its RAM and CPU are Docker limits (all of the app's containers together, on machines where
Docker uses systemd's cgroups; otherwise each container). Accounts see **Ready-made** app recipes of store apps the
host turned on for them, and the host's own apps the host lets them add. They don't pick the host's network folders,
don't use the GPU and can't paste compose files.

**Each account has its own folders on every machine** (`media/accounts/<account>/`): an account's store app gets its
folders there (`accounts/<account>/app-<id>/...`), and the folder store apps share (Runtipi's root folder) is the
account's own (`accounts/<account>/shared` in the agent's data), so apps of different accounts never share or overwrite
files. Apps made before that are moved there once, when gmAdmin starts after the update. Shared folders in an app's
Files page show at the top; read-only ones can't be changed there either.

**Moving an app** to the machines of another node class (Settings → **Move to <class> nodes**): it stops, its agent
sends everything it has (its data, its recipe and settings, its folders on that machine) to the new machine's agent,
which installs it with the same id and starts it; then it is removed from the old machine. An app with a network
folder, a shared folder of the host or taken over from ZeroOS can't move.

## Moving from ZeroOS

**Host area → Library → Import from ZeroOS**:

- **On this machine**: gmAdmin reads ZeroOS's apps (`/var/lib/zeroos`). **Take over** stops the app in ZeroOS and
  starts it in gmAdmin from the same folder: the same data, network folders, address and port. Nothing is copied. Its
  Compose project keeps ZeroOS's name (`zeroos-<app>`), so named volumes and its home address stay. Network folders,
  playit (ZeroOS's account and tunnels: gmAdmin's playit agent takes over from ZeroOS's) and the backup schedule are
  set up in gmAdmin from ZeroOS's settings. When every app is taken over: `sudo systemctl disable --now zeroos`.
- **From a ZeroOS backup in a network folder**: pick the folder ZeroOS backed up to; each app with backups can be put back.

## The command line

```
sudo gmadmin status            gmAdmin's address, apps and servers, network folders, playit
sudo gmadmin doctor            checks Docker, gmAdmin, Wings, the agent, network folders, disk space
sudo gmadmin update            update gmAdmin (apps and servers keep running); goes back by itself if it doesn't start
sudo gmadmin revert            go back to an earlier version, or to the settings from an earlier time
sudo gmadmin reset-password <name>
sudo gmadmin apps              list apps; apps start|stop|restart|logs <app>
sudo gmadmin logs | restart | start | stop
```

`update` keeps the version before (its image, its agent and its settings) in `/opt/gmadmin/versions` (the last 5).
The agent keeps a copy of its own settings every night: `sudo gmadmin-agent revert`.

## Where things are

| What | Where |
| --- | --- |
| The agent | `/usr/local/bin/gmadmin-agent`, `gmadmin-agent.service` |
| Its key | `/etc/gmadmin/agent.token` |
| Apps' own data, the agent's database | `/var/lib/gmadmin` (`apps/<id>/`, `agent.db`) |
| Network folders | `/mnt/gmadmin/<share>` |
| The web address service | `/var/lib/gmadmin/proxy` (`Caddyfile`, certificates) |
