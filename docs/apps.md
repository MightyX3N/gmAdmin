# Apps and your home server

gmAdmin also runs **apps**: Jellyfin, Nextcloud, Immich, Vaultwarden, Home Assistant and hundreds more, from the
[Runtipi](https://github.com/runtipi/runtipi-appstore) and [CasaOS](https://github.com/IceWhaleTech/CasaOS-AppStore)
app stores, or any `docker-compose.yml` of your own. With a NAS for the big files, gmAdmin is a home server
(NAS-like system) as well as a game server panel: one panel for both.

- [How it works](#how-it-works)
- [Adding an app](#adding-an-app)
- [An app's pages](#an-apps-pages)
- [Your NAS](#your-nas)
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
machine itself as a system service, next to Docker, because it does things a container can't do well: it mounts NAS
shares before Docker starts apps at boot, and gives apps their own address on the home network. `install.sh` installs
it; machines that join with the command from **Host area → Nodes** get it too.

**Installed gmAdmin with its `docker-compose.yml` instead?** Then the agent isn't there yet: the Apps tab, NAS & storage,
Sharing online, Import from ZeroOS and the first setup show **Install the agent**. gmAdmin installs it through Docker
(a root helper in its container, `scripts/docker/agent-installer.js`, runs a short-lived container from gmAdmin's own
image): it copies the agent and the `gmadmin` command onto the machine, installs what NAS shares need (Debian/Ubuntu),
and starts the agent as the same systemd service `install.sh` makes. On a machine without systemd the agent runs in
its own always-restarting container (`gmadmin-agent`) that works on the machine itself. Accounts that aren't the host
see "Ask the host to install gmAdmin's agent".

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
- **Folders on your NAS** (the host): where it finds films, photos... Big files stay on the NAS; the app's own data
  (settings, database) stays on the machine's SSD.
- **Reached from**: only at home, playit.gg, port forwarding, or a web address with HTTPS
  ([below](#how-people-reach-an-app)).
- **Plan** (accounts, when plans are in use).

The host can also **paste a docker-compose.yml** (Host area → Library → Apps): gmAdmin shows what it runs, which
port is its page and which `${SETTINGS}` it needs, then runs it as written. A compose file can do anything on the
machine, so only the host can add one.

The host decides which store apps accounts can add: **Host area → Library → Apps → Turn on**.

## An app's pages

| Page | What it has |
| --- | --- |
| Dashboard | CPU, RAM, storage (against the plan's limits), GPU, an update when there is one, its containers, backups |
| Logs | what its containers write, as it comes |
| Files | its own folder, and its NAS folders (`NAS - Films`), in the same file manager as servers have |
| Address | its own address at home, and how people reach it from anywhere |
| Backups & updates | updates with undo, backups, putting a backup back |
| Admins | who else can manage it, and what each may do |
| Settings | name, GPU, NAS folders, its compose file (your own apps), removing it |

App permissions: open it, start/stop/restart, see its logs, see and change its files, change its settings and
address, backups and updates. The owner (and the host) has them all.

## Your NAS

**Host area → NAS & storage → Add a share (SMB)**: the NAS's address, the share, a user and password
(**List the NAS's shares** shows what it has). gmAdmin mounts it under `/mnt/gmadmin/<name>`.

- Shares are connected **before Docker starts apps at boot** (`gmadmin-nas.service`, ordered before `docker`). When a
  share comes back after being away, the apps that use it are started again; an app waiting for its NAS says so.
- The folder picker (when adding an app, on its Settings page, for backups) browses this machine and the shares.
- "Show shares as folders on the Files pages of apps that use them" puts an app's NAS folders on its Files page.

## Backups

**Host area → NAS & storage → Backups of apps**: where (a folder on the NAS, usually), every night or every week at
an hour, how many to keep per app, and whether new apps are backed up by themselves.

- A backup holds the app's own data, its compose file and its settings. Its NAS folders aren't in it: they are on the
  NAS already.
- **Put back** (on the app's Backups & updates page) can be undone for a week.
- Backups can be downloaded (`.tar.gz`).
- A removed app can be brought back from its backups, on this machine or a new one; its NAS folders are found again
  by the share's name.

## Updates you can undo

An app stays on its version until you update it. **Update** copies the app's own data first; if the new version
doesn't start, the old one comes back by itself. The last update can be **undone for a week**. "Check for newer builds
of the same version too" looks for newer images published under the same tag (`:latest`); nothing updates by itself.

## How people reach an app

- **At home**: the app gets **its own address from your router** (a macvlan network, `zeroos-lan`), the same every
  time, so phones and TVs find it like any device. This needs the machine on a network cable. Off: it uses the
  machine's address and a port.
- **Only at home**: nobody outside can reach it.
- **playit.gg**: from anywhere, nothing to set up in your router. gmAdmin makes the tunnels before the app starts.
- **Port forwarding**: from anywhere on your own internet address. gmAdmin asks your router (UPnP or NAT-PMP) to
  forward the ports, asks again every 20 minutes, and closes them when they aren't needed; a router that doesn't
  answer gets a line saying what to set up in it.
- **A web address with HTTPS**: `jellyfin.example.com`. Point it to your home's address at your domain's DNS. gmAdmin
  runs [Caddy](https://caddyserver.com) (Apache-2.0, `gmadmin-proxy`) on ports 80 and 443, which gets the certificate
  from Let's Encrypt; the router is asked to forward 80 and 443.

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

With plans in use, an account picks a plan when adding an app, like a server. Plans can be for games, apps, or both
(**Host area → Plans**). An app on a plan counts as one of the plan's servers, always running, and gets the plan's
RAM and CPU as Docker limits (all of the app's containers together, on machines where Docker uses systemd's cgroups;
otherwise each container). Accounts don't pick folders on the host's NAS, don't use the GPU and can't paste compose
files. A plan with nothing on it anymore ends.

## Moving from ZeroOS

**Host area → Library → Import from ZeroOS**:

- **On this machine**: gmAdmin reads ZeroOS's apps (`/var/lib/zeroos`). **Take over** stops the app in ZeroOS and
  starts it in gmAdmin from the same folder: the same data, NAS folders, address and port. Nothing is copied. Its
  Compose project keeps ZeroOS's name (`zeroos-<app>`), so named volumes and its home address stay. NAS shares,
  playit (ZeroOS's account and tunnels: gmAdmin's playit agent takes over from ZeroOS's) and the backup schedule are
  set up in gmAdmin from ZeroOS's settings. When every app is taken over: `sudo systemctl disable --now zeroos`.
- **From a ZeroOS backup on the NAS**: pick the folder ZeroOS backed up to; each app with backups can be put back.

## The command line

```
sudo gmadmin status            gmAdmin's address, apps and servers, NAS shares, playit
sudo gmadmin doctor            checks Docker, gmAdmin, Wings, the agent, NAS shares, disk space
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
| NAS shares | `/mnt/gmadmin/<share>` |
| The web address service | `/var/lib/gmadmin/proxy` (`Caddyfile`, certificates) |
