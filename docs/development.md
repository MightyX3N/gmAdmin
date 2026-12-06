# Development

How to work on gmAdmin itself. To extend it without changing gmAdmin, write a [plugin](plugins.md) instead.

## Requirements
- Linux (or WSL), since the Garry's Mod server and SteamCMD are Linux builds here.
- Node.js 22 or newer.
- The 32-bit libraries srcds needs (`lib32gcc-s1 lib32stdc++6 libc6-i386 lib32z1`) and `script` from util-linux.
- SteamCMD, or let a recipe install the server with one you point to with `TXHOST_STEAMCMD`.

## Project structure
- `core`: the backend (TypeScript), bundled with esbuild.
    - `boot`: startup code.
    - `deployer`: the recipe engine and deployer.
    - `lib`: stateless helpers (`steamcmd.ts`, `serverUpdater.ts`, ...).
    - `modules`: the stateful parts of gmAdmin. gmAdmin's own: `GameAdapters` (how to run each game, Garry's Mod built in), `Workshop`, `PluginManager`. The rest comes from txAdmin (`FxRunner` starts the server, `FxMonitor` watches it, `FxPlayerlist`, `Logger`, `AdminStore`, `Database`, ...).
    - `routes`: the web routes. gmAdmin's are in `routes/gmadmin`.
- `panel`: the web panel (React, Vite, Tailwind, shadcn/ui). gmAdmin's pages are in `panel/src/pages/gmadmin`.
- `web`: the older server-rendered pages (EJS) still used for setup, deployer, CFG editor and some others.
- `gmod/gmadmin`: the companion Garry's Mod addon (Lua), see [lua.md](lua.md).
- `recipes`: the built-in recipes and their index.
- `plugins/verified.json`: the verified plugin list.
- `examples/plugins`: example plugins.
- `shared`: code and types used by both core and panel.
- `locale`: translations.
- `scripts/build/gmadmin.ts`: the build script.

## Setting up
```sh
git clone https://github.com/MightyX3N/gmAdmin
cd gmAdmin
npm install
```

## Building and running
```sh
npm run build                         # panel + core into ./dist
npx tsx scripts/build/gmadmin.ts --skip-panel   # core only, faster

TXHOST_DATA_PATH=$HOME/gmadmin-data TXHOST_SERVER_PATH=$HOME/gmadmin-servers \
  node dist/core/index.js
```
Open `http://localhost:40120`. Changes to EJS templates in `web` need a gmAdmin restart.

To run the Docker image you built: `docker build -t gmadmin . && docker compose up` (change the image in `docker-compose.yml` to `gmadmin`).

## Checks
```sh
npm test            # unit tests
npm run build       # also catches errors esbuild and Vite can find
```

## Notes
- Internal names still say `txAdmin`, `fxserver` and `fxRunner` in many places (config keys, event names, headers like `X-TxAdmin-Token`). They're kept so code can still be merged from txAdmin; the user-facing text says gmAdmin.
- The player database key that txAdmin calls `license` holds the SteamID64.
- Admin Steam logins are stored in the `citizenfx` provider slot of `admins.json` for the same reason.
- Settings are defined with zod schemas in `core/modules/ConfigStore/schema`. Game-specific settings are not there: each game adapter declares its own, stored in `server.gameSettings`.
