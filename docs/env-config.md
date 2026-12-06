# Environment Variables

gmAdmin is configured with `TXHOST_*` environment variables (the same names as txAdmin). Every one of them also works with a `GMADMIN_` prefix instead, for example `GMADMIN_TXA_PORT=40121`.
They're mostly for hosting providers and for running several servers on one machine. Most people only need the Docker defaults (see [docker.md](docker.md)).

> [!TIP]
> These variables can hold secrets (database passwords, API keys). Set them only for gmAdmin, not system-wide.


## Variables Available

### General
- **TXHOST_DATA_PATH**
    - **Default value:** `/data` in Docker, otherwise `<gmAdmin folder>/../txData`.
    - The folder with gmAdmin's data: `admins.json`, and a folder per profile with settings, the player database, logs, the Workshop list and plugins.
- **TXHOST_SERVER_PATH**
    - **Default value:** `/server` in Docker, otherwise the data folder.
    - Where the setup wizard suggests deploying new game servers (as a subfolder).
- **TXHOST_STEAMCMD**
    - **Default value:** `/opt/steamcmd/steamcmd.sh` in Docker. Otherwise gmAdmin looks in `/opt/steamcmd`, the data folder and the `PATH`.
    - Path to `steamcmd.sh`, used by recipes, the Workshop and **Update files**.
- **TXHOST_PROFILE**
    - **Default value:** `default`.
    - The profile folder inside the data folder. Prefer separate data folders for separate servers, since `admins.json` is shared between profiles.
- **TXHOST_GAME_NAME**
    - **Default value:** _undefined_.
    - Only show recipes tagged with this game in the setup wizard, for example `gmod`.
- **TXHOST_MAX_SLOTS**
    - **Default value:** _undefined_.
    - The most player slots the server may have. The deployer and *Settings > Game Server* are capped to it, and the server is started with at most this `maxplayers`.
- **TXHOST_QUIET_MODE**
    - **Default value:** `false`.
    - If true, the game server's output isn't copied to gmAdmin's own output (`docker logs`), only to the Live Console.
    - If enabled, server owners can't turn it off in *Settings > Server*.
- **TXHOST_API_TOKEN**
    - **Default value:** _undefined_.
    - **Options:** `disabled` or a string matching `/^[A-Za-z0-9_-]{16,48}$/`.
    - The token for the `/host/status` endpoint, sent in the `x-txadmin-envtoken` header or the `?envtoken=` URL parameter.
    - If token is _undefined_: endpoint disabled & unavailable.
    - If token is string `disabled`: endpoint will be publicly available without any restrictions.
    - If token is present: endpoint requires the token to be present.

### Networking
- **TXHOST_TXA_URL:**
    - **Default value:** _undefined_.
    - If set, this is the public URL gmAdmin shows in its startup message.
    - Useful in containers or behind a reverse proxy.
- **TXHOST_TXA_PORT**
    - **Default value:** `40120`.
    - The TCP port of the web panel.
- **TXHOST_FXS_PORT**
    - **Default value:** _undefined_.
    - Forces the game server's port. It overrides the port in *Settings > Game Server*.
- **TXHOST_INTERFACE**
    - **Default value:** `0.0.0.0`.
    - Which IP address the panel listens on and the game server binds to.

### Provider
- **TXHOST_PROVIDER_NAME**
    - **Default value:** `Host Config`.
    - A short name to identify this hosting provider.
    - The value must be between 2 and 16 characters long and can only contain letters, numbers, underscores, periods, hyphens, and spaces. Must not start or end with special chars, and must not have two subsequent special chars.
    - Shown in warnings when a setting goes against a `TXHOST_*` variable.
- **TXHOST_PROVIDER_LOGO**
    - **Default value:** _undefined_.
    - The URL for the hosting provider logo which will appear at the login page.
    - The maximum image size is **224x96**.
    - You can create a theme-aware URL by including a `{theme}` placeholder in the URL, which will be replaced by `light` or `dark` at runtime, depending on the theme being used, eg. `https://.../logo_{theme}.png`.


### Defaults 
- **TXHOST_DEFAULT_DB<HOST|PORT|USER|PASS|NAME>**
    - **Default value:** _undefined_.
    - Pre-fills the database fields in the deployer, for recipes that use the database tasks.
    - All values are taken as strings without validation.
- **TXHOST_DEFAULT_STEAMKEY**
    - **Default value:** _undefined_.
    - Pre-fills the Steam Web API key in the deployer (32 hex characters, from [steamcommunity.com/dev/apikey](https://steamcommunity.com/dev/apikey)).
- **TXHOST_DEFAULT_GSLT**
    - **Default value:** _undefined_.
    - Pre-fills the Game Server Login Token in the deployer (32 hex characters, from [steamcommunity.com/dev/managegameservers](https://steamcommunity.com/dev/managegameservers), App ID 4000).
- **TXHOST_DEFAULT_ACCOUNT**
    - **Default value:** _undefined_.
    - Creates the master account on first boot, so there's no PIN step. Format: `username:steamId64:bcryptHash`.
        - **Username:** 3 to 20 letters, numbers, `.`, `-` or `_`, starting and ending with a letter or number.
        - **SteamID64:** The owner's SteamID64 (`7656119...`). They can then log in with Steam.
        - **Password:** A bcrypt hash of the backup password.
    - At least the SteamID64 or the password must be set. Without a password, the owner is asked to set one on first login.
    - Examples:
        - `owner:76561197960287930`
        - `owner:76561197960287930:$2a$11$K3HwDzkoUfhU6.W.tScfhOLEtR5uNc9qpQ685emtERx3dZ7fmgXCy`
        - `owner::$2a$11$K3HwDzkoUfhU6.W.tScfhOLEtR5uNc9qpQ685emtERx3dZ7fmgXCy`



## Examples

### Docker `.env` file for a hosting provider
```dotenv
# Limits for this customer
TXHOST_MAX_SLOTS=32
TXHOST_FXS_PORT=27035
TXHOST_TXA_PORT=40135
TXHOST_QUIET_MODE=true

# Customer's account (they log in with Steam)
TXHOST_DEFAULT_ACCOUNT=customer:76561197960287930

# Deployer defaults
TXHOST_DEFAULT_DBHOST=db.example.com
TXHOST_DEFAULT_DBUSER=u538241
TXHOST_DEFAULT_DBPASS=4b6c3_1919_ab04df6
TXHOST_DEFAULT_DBNAME=db538241

# Provider details
TXHOST_PROVIDER_NAME=ExampleHosting
TXHOST_PROVIDER_LOGO=https://example.com/logo_{theme}.png
```
Load it with `env_file: .env` in docker compose, or `--env-file .env` with `docker run`. Remember to publish the matching ports.

### Two servers on one machine without Docker
```bash
GMADMIN_DATA_PATH=/srv/gm2/data GMADMIN_SERVER_PATH=/srv/gm2/server \
GMADMIN_TXA_PORT=40121 GMADMIN_FXS_PORT=27016 \
node /opt/gmadmin/core/index.js
```
