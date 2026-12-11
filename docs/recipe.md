# Recipes

A recipe is a game from the library set up a certain way: OpenRP is Garry's Mod with the OpenRP gamemode and Counter-Strike: Source content, a Minecraft recipe could be Paper with a set of plugins.
A recipe works for any game. It:

- names the game it's for (a file of the game library),
- sets some of that game's settings (the egg's variables, like `GAMEMODE` or `MINECRAFT_VERSION`),
- and has steps that run right after the game's own install, on the node, in the same install container, inside the server's folder.

Because the steps run on the node, downloads go straight to the machine the server is on. A **Reinstall** runs the game's install and the recipe's steps again.

Recipes show up in **Servers → Add server** (under *Ready-made*) and on the setup screen of a new gmAdmin. When picking a game that has recipes, the form also has a **Recipe** field.

> [!WARNING]
> A recipe can download and run anything in the install container. Only use recipes from people you trust.

Example:
```yaml
$engine: 4
name: My RP Server
author: Me
description: Garry's Mod with my gamemode, CS:S content and some Workshop addons.
game: games-steamcmd/gmod/egg-garrys-mod.yaml

variables:
  GAMEMODE: mygamemode
  SRCDS_MAP: gm_construct
  MAX_PLAYERS: 32

tasks:
  - action: mount_game
    appid: 232330
    path: mounts/css
    game: cstrike

  - action: download_github
    src: me/mygamemode
    dest: garrysmod/gamemodes/mygamemode

  - action: workshop_add
    ids:
      - 557962238                                                     # ULib
      - https://steamcommunity.com/sharedfiles/filedetails/?id=557962280  # ULX

  - action: write_file
    file: garrysmod/cfg/server.cfg
    data: |
      hostname "{{serverName}}"
      sv_lan 0
```

## Where recipes come from

gmAdmin ships the ones in the `recipes` folder, listed in `recipes/index.json`, and also lists newer ones from the `recipes/index.json` in the gmAdmin repository:

```json
[
    {
        "id": "openrp",
        "name": "OpenRP",
        "description": "Garry's Mod with the OpenRP roleplay gamemode...",
        "url": "builtin:openrp.yaml",
        "game": "games-steamcmd/gmod/egg-garrys-mod.yaml"
    }
]
```

`url` is `builtin:<file>` for a file in the `recipes` folder, or an `https://` link to the YAML.

## The recipe

- `$engine`: `4`.
- `name`, `author`, `description`: shown when picking a recipe.
- `game`: the game library file the recipe is for, like `games-steamcmd/gmod/egg-garrys-mod.yaml` or `minecraft/java/paper/egg-paper.yaml`. The **Game library → Add from library** dialog shows them. If the game isn't added yet, making a server with the recipe adds it.
- `variables`: values for the game's settings (the egg's variables). They're filled in on the new server form and can still be changed there.
- `tasks`: the steps, see below.
- `readonly-folders`, `readwrite-folders`, `temp-folders`: folders the server gets, see [Folders](#folders).
- `plan-only`: the tiers of the upgrade path (by name) that may use the recipe, like `plan-only: [Tier 2, Tier 3]`.
  The host can change it on the recipe's Edit page (**Which tiers can use it**); the host can always use it.

For Garry's Mod, gmAdmin starts the server with its own settings, taken from `GAMEMODE`, `SRCDS_MAP`, `MAX_PLAYERS`, `TICKRATE`, `WORKSHOP_ID` and `STEAM_ACC` when the server is made. They can be changed later in *Settings > Game Server*.

## Steps

Steps run one after the other, and the first failure stops the install (the server's console shows which step and why).
Paths are relative to the server's folder and can't leave it.
`{{serverName}}` in any text is replaced by the server's name.

**Available actions:**
- [download_github](#download_github)
- [download_file](#download_file)
- [unzip](#unzip)
- [write_file](#write_file)
- [replace_string](#replace_string)
- [ensure_dir](#ensure_dir), [remove_path](#remove_path), [move_path and copy_path](#move_path-and-copy_path)
- [steamcmd_app_update](#steamcmd_app_update)
- [mount_game](#mount_game) (Garry's Mod)
- [workshop_add](#workshop_add) (Garry's Mod)
- Steps added by plugins, named `<pluginid>_<name>` (see [plugins.md](plugins.md)).

### `download_github`
Downloads a GitHub repository, or one folder of it.
- `src`: `owner/repo` or a github.com link.
- `ref`: *(optional)* a branch or tag. Default: the repository's default branch.
- `subpath`: *(optional)* only this folder of the repository.
- `dest`: where to put it.
```yaml
- action: download_github
  src: TeamUlysses/ulib
  dest: garrysmod/addons/ulib
```

### `download_file`
- `url`: the file's address.
- `path`: where to save it (a file name).
```yaml
- action: download_file
  url: https://example.com/pack.zip
  path: tmp/pack.zip
```

### `unzip`
- `src`: the zip file.
- `dest`: the folder to extract into (`./` for the server's folder).
```yaml
- action: unzip
  src: tmp/pack.zip
  dest: ./
```

### `write_file`
- `file`: the file to write (folders are made).
- `data`: the text.
- `append`: *(optional)* `true` adds to the end instead of replacing the file.
```yaml
- action: write_file
  file: garrysmod/cfg/server.cfg
  data: |
    hostname "{{serverName}}"
```

### `replace_string`
Replaces plain text (not a pattern) in one or more files, on every line.
- `file`: a file, or a list of files.
- `search`: the text to find (one line).
- `replace`: what to put instead.
```yaml
- action: replace_string
  file: config/settings.yml
  search: "max-players: 20"
  replace: "max-players: 50"
```

### `ensure_dir`
- `path`: a folder to make.

### `remove_path`
- `path`: a file or folder to delete.

### `move_path` and `copy_path`
- `src`: the file or folder.
- `dest`: where it goes (`move_path` replaces what's there).

### `steamcmd_app_update`
Installs a Steam app with SteamCMD (anonymous login), tried up to three times.
- `appid`: the Steam App ID.
- `path`: where to install it (`./` for the server's folder).
```yaml
- action: steamcmd_app_update
  appid: 232330
  path: mounts/css
```

### `mount_game`
Garry's Mod: installs another Source game's dedicated server and mounts its content in `garrysmod/cfg/mount.cfg`, so maps and models that need it work. Most RP maps need Counter-Strike: Source.
- `appid`: the App ID of the game's dedicated server. CS:S is `232330`, TF2 is `232250`.
- `path`: where to install it.
- `game`: the content folder inside that install, also the name in `mount.cfg`: `cstrike` for CS:S, `tf` for TF2.
```yaml
- action: mount_game
  appid: 232330
  path: mounts/css
  game: cstrike
```

### `workshop_add`
Garry's Mod: adds Workshop items or collections to the server's Workshop list. gmAdmin downloads them when the server starts and keeps them up to date. (Also allowed as a top-level `workshop:` list.)
- `ids`: Workshop IDs or links.
```yaml
- action: workshop_add
  ids: [557962238, 557962280]
```

## Folders

A recipe can give the server (or app) folders, each with a name and where it is seen inside:

```yaml
readonly-folders:              # it can only read them
  modpack: { to: /home/container/mods, ask: Modpack }
readwrite-folders:             # it can change what's in them
  backups: { to: /home/container/backups, ask: Backups }
temp-folders:                  # emptied every time it starts, not backed up
  cache: { to: /home/container/cache, ask: Cache }
```

Each read-only or read-and-write folder is filled with one of the host's **shared folders** (Host area → Shared
folders: a folder on a machine, or one of its network folders, shared read-only or read and write) or a new folder of
its own. A shared folder keeps its own access: one the host shares read-only stays read-only, also in a
read-and-write folder. On the recipe's Edit page
the host says what each folder is filled with: a shared folder (fixed: accounts can't change it), **Ask when it's
added** (the person adding it picks a shared folder that fits, or a new folder), or a new folder of its own.

- A server or app that gets a shared folder goes on that folder's machine.
- For a game server, `to` is inside the container; a folder of its own has to be inside its folder
  (`/home/container/...`) and is a normal folder there (the server can change it). Shared and temporary folders are
  mounted by Wings; the server's Files page shows them (a read-only one with a lock, its files can be downloaded).
- For an app, a folder of its own is in its own storage (`folders/<name>` on its Files page, backed up with it);
  in a `readonly-folders` slot the app can only read it, and you fill it on the Files page. Temporary ones are
  emptied when it is started from gmAdmin.

## How the steps run

The install container is the game's own (Debian or Alpine based), so steps are turned into plain shell that works in both, using `curl`, `tar`, `unzip`, `awk` and, when there is one, `git`. The game's install script runs first, unchanged, and the recipe only runs when it worked.

## App recipes

A recipe can set up an app from the app stores instead of a game: `app:` (the app's store id) instead of `game:`. It
shows in **Add server → Apps → Ready-made**. App recipes have no steps; they have:

- `folders`: for each of the app's folders (its key, as the store app names it), `ask` (the question next to the
  folder list: a network folder, or this machine), `make` (folders made in the picked one if missing; ones already
  there are used as they are) and `inside` (where the app sees the picked folder).
- `setup`: gmAdmin's own first-time setup of the app after it installed. Now: `jellyfin` with `libraries` (`name`,
  `type`: `movies`, `tvshows`, `music`, `mixed`..., `folder`: one of the made folders). The person adding it gives
  Jellyfin's admin name and password; gmAdmin does the setup wizard through Jellyfin's API, then adds the libraries.

App recipes with `folders` are for the host (accounts don't pick folders on the host's machine). App recipes with
[`readonly-folders` / `readwrite-folders` / `temp-folders`](#folders) are for accounts too: their folders are the
host's shared folders or their own. A library can be on one of those (`slot:` instead of `folder:`).

```yaml
$engine: 4
name: Jellyfin with your media
description: Films, Series and Music as Jellyfin's libraries, in folders of its own.
app: jellyfin
readwrite-folders:          # its own folders by default: Jellyfin and its owner (Files page) add and change files
  films: { to: /media/films, ask: Films }
  series: { to: /media/series, ask: Series }
  music: { to: /media/music, ask: Music }
temp-folders:
  transcodes: { to: /config/cache/transcodes, ask: Transcodes }
setup:
  jellyfin:
    libraries:
      - { name: Films, type: movies, slot: films }
      - { name: Series, type: tvshows, slot: series }
      - { name: Music, type: music, slot: music }
```

### Settings and setup steps

An app recipe can ask for settings before it installs and run setup steps after it installed (`setup:` as a list).
The built-in **WordPress** recipe (`recipes/wordpress.yaml`) is the example: no setup screen to click through.

```yaml
$engine: 4
name: WordPress
app: wordpress
settings:
  title:    { ask: "Site title", default: "My website" }
  language: { ask: "Language", from: languages, default: en_US }
  admin:    { ask: "Admin account", make: wp-admin }
  signin:   { ask: "Sign in with gmAdmin", host-only: true }
  roles:    { ask: "Roles in step", host-only: true }
setup:
  - wp core install
  - wp language core install {{language}} --activate
  - if: signin
    host-only: true
    run: gmadmin-signin
```

Settings (`settings:`, each by its key):

- `ask`: the label. `hint`: the line under it. `default`: what it starts with.
- A plain setting is a text box. `from: languages` is a list to pick from (WordPress's language codes).
  `make: wp-admin` asks for an account: a name, an email and a password (at least 8 characters).
  `type: check` is on or off; a host-only setting with nothing to type is on or off by itself (on by default).
- `host-only: true`: shown and used only when the recipe is added as a host server (Host area → Host servers → Add).
  When an account adds the recipe it isn't shown, and gmAdmin refuses it if it is sent anyway (the API too).

Setup steps (`setup:`, in order, after the app installed):

- A command run inside the app's main part. `{{key}}` is replaced by a setting (`{{admin.name}}`, `{{admin.email}}`
  for an account); values are put in after the line is split into words, so spaces in them are safe.
- `wp …` is [WP-CLI](https://wp-cli.org) (MIT), run as the web server's user. gmAdmin downloads it and gives it to the
  app when its image doesn't have it (the app needn't reach the internet). `wp core install` gets the site's address,
  the `title` setting and the admin added by gmAdmin; the admin's password goes in on WP-CLI's input, never as a word.
- `if: <setting>`: only when that on/off setting is on. A step that depends on a host-only setting is host-only too.
- gmAdmin's own steps (host servers only): `gmadmin-signin` ("Sign in with gmAdmin": installs the OpenID Connect
  Generic Client plugin from wordpress.org, GPL-2.0+, and gmAdmin's own plugin, and registers the site with gmAdmin's
  OpenID Connect provider), `gmadmin-roles` (Host area → Roles: a role's WordPress roles are given and taken on the
  site) and `gmadmin-accounts` (someone who signs up on the website gets a gmAdmin account with the roles new accounts
  get).

How it went is in the app's activity ("WordPress: set up (…)" or "the setup didn't finish: …").
On networks that inspect TLS with their own certificate authority (`GMADMIN_EXTRA_CA_FILE`), WordPress is made to
trust it too, so it can download languages.
