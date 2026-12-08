# Running gmAdmin in Docker

The image `ghcr.io/mightyx3n/gmadmin` contains gmAdmin, SteamCMD and the 32-bit libraries the Source dedicated server needs. The game server itself is **not** in the image: the setup wizard downloads it into the `/server` volume, so it survives image updates.

## docker compose

The `docker-compose.yml` in the repository runs gmAdmin **and Wings** on the same machine, so it can run servers of any game in their own containers too (see [hosting.md](hosting.md)). For one Garry's Mod server without Wings, this is enough (`docker-compose.simple.yml`):

```yaml
services:
  gmadmin:
    image: ghcr.io/mightyx3n/gmadmin:latest
    container_name: gmadmin
    restart: unless-stopped
    ports:
      - "40120:40120/tcp"   # gmAdmin web panel
      - "27015:27015/udp"   # Garry's Mod
      - "27015:27015/tcp"
    volumes:
      - ./data:/data        # gmAdmin settings, admins, database, logs
      - ./server:/server    # game server files (several GB)
    environment:
      - TZ=Europe/Copenhagen
      - PUID=1000
      - PGID=1000
    stop_grace_period: 30s
```

```bash
docker compose up -d
docker compose logs -f      # shows the PIN for the first login
```

Then open `http://<host>:40120`.

## Volumes

| Path in the container | What's in it |
| --- | --- |
| `/data` | gmAdmin's data (the "txData" folder): `admins.json`, the `default` profile with settings, player database, logs, Workshop list and plugins. |
| `/server` | Game servers. The setup wizard suggests `/server/<name>` for new deployments. A server install with CS:S content is around 5 GB. |

gmAdmin runs as uid/gid **1000** by default. Change it with `PUID` and `PGID`, for example to match the user that owns your files.
On start the container gives `/data` and `/server` to that user if they belong to someone else (like folders Docker created as root), so there's nothing to `chown` yourself.
If you run the container with `user:` set, it can't fix owners and the folders must already be writable by that user.

## Ports

- **40120/tcp:** the panel. Change it with `TXHOST_TXA_PORT`, and change the published port to match.
- **27015/udp and tcp:** the game server. If you change the port in *Settings > Game Server*, publish the new port instead. Hosts can lock it with `TXHOST_FXS_PORT`.

If you run more servers, give each container its own volumes and ports.

## Environment variables

Everything in [env-config.md](env-config.md) works. The image already sets:

| Variable | Value |
| --- | --- |
| `TXHOST_DATA_PATH` | `/data` |
| `TXHOST_SERVER_PATH` | `/server` |
| `TXHOST_STEAMCMD` | `/opt/steamcmd/steamcmd.sh` |
| `TXHOST_TXA_PORT` | `40120` |

`GMADMIN_*` names work too, for example `GMADMIN_TXA_PORT`.

## Updating

```bash
docker compose pull
docker compose up -d
```

Your settings and the game server stay in the volumes. The companion addon in `garrysmod/addons/gmadmin` is replaced automatically on the next server start.

To update the game server itself (and mounted games like CS:S), press **Update files** in the Game Server card on the dashboard. gmAdmin stops the server, runs SteamCMD and starts it again. Workshop items update by themselves on every start while Workshop auto-update is on.

## Stopping

`docker stop` sends SIGTERM to gmAdmin, which stops the game server first. Give it time with `stop_grace_period` (30 seconds is plenty).

## Building the image yourself

```bash
git clone https://github.com/MightyX3N/gmAdmin
cd gmAdmin
docker build -t gmadmin .
```

Set `--build-arg GMADMIN_VERSION=1.2.3` to stamp a version, otherwise the one in `package.json` is used. The build clones Pelican's egg collections for the game library (it needs internet access to GitHub).

## Troubleshooting

- **The server never shows as online:** gmAdmin checks it with a Steam query on the game port. Make sure nothing else uses that port in the container's network, and look at the live console for srcds errors.
- **"Heartbeats to gmAdmin are failing" in the console:** the companion addon can't reach the panel. The server must be started by gmAdmin (it adds `-allowlocalhttp`); don't remove that from the startup arguments.
- **SteamCMD downloads fail:** the container needs internet access to Steam. Check DNS and any firewall on the host. The first SteamCMD run after a fresh image updates itself and can take a minute.
- **Permission errors on the volumes:** don't set `user:` in compose; use `PUID`/`PGID` instead so the container can fix the folder owners itself.
