# Running gmAdmin in Docker

The image `ghcr.io/mightyx3n/gmadmin` contains gmAdmin, Wings (by the Pelican project, MIT) and SteamCMD (for Workshop downloads). Every game server runs in its own container, which Wings starts through Docker, so the gmAdmin container needs Docker's socket. Game files are not in the image: each server's files are in `/var/lib/pelican/volumes/<server>` on the machine.

## docker compose

The `docker-compose.yml` in the repository:

```yaml
services:
  gmadmin:
    image: ghcr.io/mightyx3n/gmadmin:latest
    container_name: gmadmin
    restart: unless-stopped
    network_mode: host
    volumes:
      - ./data:/data        # gmAdmin settings, admins, databases, logs
      - /var/run/docker.sock:/var/run/docker.sock
      - /var/lib/docker/containers/:/var/lib/docker/containers/
      - /etc/pelican/:/etc/pelican/
      - /var/lib/pelican/:/var/lib/pelican/
      - /var/log/pelican/:/var/log/pelican/
      - /tmp/pelican/:/tmp/pelican/
    environment:
      - TZ=Europe/Copenhagen
      - PUID=1000
      - PGID=1000
```

```bash
docker compose up -d
docker compose logs -f      # shows the PIN for the first login
```

Then open `http://<host>:40120`. gmAdmin makes this machine its first node and a setup screen asks what to run. `docker-compose.simple.yml` is the same without the comments.

## Volumes

| Path | What's in it |
| --- | --- |
| `/data` | gmAdmin's data: `admins.json`, the `default` profile with settings, player databases, logs, Workshop lists, plugins, the hosting database and Wings' config (`/data/wings`). |
| `/var/run/docker.sock` | Docker, for Wings to start the game servers' containers. |
| `/var/lib/pelican`, `/var/log/pelican`, `/tmp/pelican`, `/etc/pelican` | Wings' folders: the servers' files, logs, install scripts and the users servers run as. They must be at the same path on the machine and in the container, because Wings gives these paths to Docker. |
| `/var/lib/docker/containers` | Lets Wings read the containers' logs. |

gmAdmin and the game servers run as uid/gid **1000** by default. Change it with `PUID` and `PGID`. On start the container gives `/data` to that user if it belongs to someone else, so there's nothing to `chown` yourself. Wings itself runs as root inside the container, because it needs Docker.

## Ports

The container uses the machine's network (`network_mode: host`), so nothing needs publishing.

- **40120/tcp:** the panel. Change it with `TXHOST_TXA_PORT`.
- **Game servers:** each server gets its own port (its Node settings page shows it). Open them in your firewall, TCP and UDP.
- **40122 and 2022** (or the next free ports) are Wings' own API and SFTP on this machine; 40121 is gmAdmin's agent. They stay off the common ports (80, 443, 8080…) so apps can have them. An install that had Wings on 8080 moves it to 40122 by itself.

## Environment variables

Everything in [env-config.md](env-config.md) works, plus the ones in [hosting.md](hosting.md). The image already sets:

| Variable | Value |
| --- | --- |
| `TXHOST_DATA_PATH` | `/data` |
| `TXHOST_STEAMCMD` | `/opt/steamcmd/steamcmd.sh` |
| `TXHOST_TXA_PORT` | `40120` |
| `GMADMIN_LOCAL_NODE_DIR` | `/data/wings` |

## Updating

**Host area → Settings → Check for updates** shows whether a newer gmAdmin is published, what's new, and **Update now**, which runs the update on the machine (through Docker; with the `gmadmin` command from the install command it is `gmadmin update`, which goes back by itself if the new version doesn't start). By hand, in gmAdmin's folder:

```bash
docker compose pull
docker compose up -d
```

Update now starts gmAdmin again the way it was started: the same Compose project name, files and folder, also when an app manager like ZeroOS runs it. By hand, start it the same way as its manager does (for ZeroOS: `docker compose -p zeroos-gmadmin --project-directory data/files -f docker-compose.yml -f zeroos.yml --env-file .env up -d` in its app folder); a plain `docker compose up -d` there makes a new gmAdmin with an empty data folder.

Game servers keep running while the gmAdmin container is replaced; gmAdmin picks them up again when it's back. To update a game itself, **Reinstall** on the server's Node settings page runs its install again (and its recipe's steps).

## Building the image yourself

```bash
git clone https://github.com/MightyX3N/gmAdmin
cd gmAdmin
docker build -t gmadmin .
```

Set `--build-arg GMADMIN_VERSION=1.2.3` to stamp a version, otherwise the one in `package.json` is used. The build clones Pelican's egg collections for the game library (it needs internet access to GitHub).

## Troubleshooting

- **The setup screen says gmAdmin can't reach Docker:** the container is missing `/var/run/docker.sock:/var/run/docker.sock`.
- **Installs fail with `bind source path does not exist`:** Wings' folders aren't at the same path on the machine and in the container (see Volumes).
- **Wings problems:** its log is `/var/log/pelican/wings.log` on the machine.
- **"Heartbeats to gmAdmin are failing" in a Garry's Mod console:** the gmAdmin addon can't reach the panel. gmAdmin starts the server with `-allowlocalhttp`; don't remove it from the startup arguments.
