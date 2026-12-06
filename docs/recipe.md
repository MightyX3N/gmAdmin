# Recipes

A recipe is a YAML file that describes how to set up a server: installing it with SteamCMD, downloading gamemodes and addons, adding Workshop items and writing `server.cfg`.
You run recipes from the setup wizard: pick one of the **Popular Recipes**, paste a **Remote URL** to a YAML file, or write a **Custom** one.

Recipes are "jailed" to the folder they deploy into, so they can't touch anything outside it (like gmAdmin's `admins.json`).
At the end, gmAdmin checks the folder is a working server (for Garry's Mod: `srcds_run` and the `garrysmod` folder) and fills in the variables in `garrysmod/cfg/server.cfg`.

> [!WARNING]
> A recipe can download and run anything. Only use recipes from people you trust.

Example:
```yaml
$engine: 3
$game: gmod
name: My RP Server
version: 1.0.0
author: Me
description: Garry's Mod with my gamemode, CS:S content and some Workshop addons.

$gameSettings:
  gamemode: mygamemode
  map: gm_construct
  maxPlayers: 32

tasks:
  - action: steamcmd_app_update
    appid: 4020
    path: ./

  - action: mount_game
    appid: 232330
    path: ./mounts/css
    game: cstrike

  - action: download_github
    src: me/mygamemode
    dest: ./garrysmod/gamemodes/mygamemode

  - action: workshop_add
    ids:
      - 557962238                                                     # ULib
      - https://steamcommunity.com/sharedfiles/filedetails/?id=557962280  # ULX

  - action: write_file
    file: ./garrysmod/cfg/server.cfg
    data: |
      hostname "{{serverName}}"
      sv_lan 0
```


## Meta data
- **Game** *(optional)*:
  - `$game`: Which game this recipe is for. Default `gmod`. Other values only work when a plugin adds that game.
  - `$gameSettings`: Values for *Settings > Game Server* after the deploy, like `gamemode`, `map`, `maxPlayers`, `tickrate` or `port`. Anything the game doesn't know is ignored.
- **Engine** *(optional)*:
  - `$engine`: The recipe engine version. gmAdmin's is `3`.
  - `$steamRequired`: `true` makes the Steam Web API key mandatory in the deployer (for example when the recipe uses a Workshop collection).
- **General** *(strongly recommended)*:
  - `name`: Short name, under 24 characters.
  - `version`: Version of your recipe.
  - `author`: Short author name, under 24 characters.
  - `description`: One or more lines, under 256 characters. See https://yaml-multiline.info for multiline strings.


## Context variables
Tasks share a set of variables. They come from the recipe's `variables`, from the deployer's second step (what the user types) and from gmAdmin itself.
Any `{{name}}` in a file is replaced by `replace_string`, and `garrysmod/cfg/server.cfg` gets all of them replaced automatically at the end.

Set by gmAdmin:
- `deploymentID`: The short recipe name plus a hex timestamp, like `MyRPServer_15BA5F`. Also used as the default folder name.
- `serverName`: The server name from the setup wizard.
- `recipeName`, `recipeAuthor`, `recipeVersion`, `recipeDescription`: From the recipe's meta data.
- `maxPlayers` (and `maxClients`, same value): From the deployer. Hosts can cap it with `TXHOST_MAX_SLOTS`.
- `steam_webApiKey`: The Steam Web API key typed in the deployer (can be empty).
- `gslt`: The Game Server Login Token typed in the deployer (can be empty).
- `masterSteamId64`: The SteamID64 of the admin running the deploy, if they logged in with Steam. Handy for making them superadmin in an admin mod.
- `dbHost`, `dbPort`, `dbUsername`, `dbPassword`, `dbName`, `dbDelete`, `dbConnectionString`: Only when the recipe uses the database tasks.

You can't redefine those in `variables`. Your own:
```yaml
variables:
  currency: "$"
  startMoney: 5000
```


## Tasks
Tasks run one after the other, and the first failure stops the deploy.
Careful with indentation: YAML cares about spaces.
Every task accepts `timeoutSeconds` to change its time limit.

**Available actions:**
- [steamcmd_app_update](#steamcmd_app_update)
- [mount_game](#mount_game)
- [workshop_add](#workshop_add)
- [download_github](#download_github)
- [download_file](#download_file)
- [unzip](#unzip)
- [move_path](#move_path)
- [copy_path](#copy_path)
- [remove_path](#remove_path)
- [ensure_dir](#ensure_dir)
- [write_file](#write_file)
- [replace_string](#replace_string)
- [connect_database](#connect_database)
- [query_database](#query_database)
- [load_vars](#load_vars)
- Tasks added by plugins, named `<pluginid>_<name>` (see [plugins.md](plugins.md)).

### `steamcmd_app_update`
Installs or updates a Steam app with SteamCMD (anonymous login).
gmAdmin remembers the app, so **Update files** on the dashboard can update it later.
- `appid`: The Steam App ID. Garry's Mod dedicated server is `4020`.
- `path`: *(optional)* Where to install it, default `./`.
- `beta`: *(optional)* A beta branch, like `x86-64` for the 64-bit server.
- `validate`: *(optional)* Check all files after downloading. Default `true`.
```yaml
- action: steamcmd_app_update
  appid: 4020
  path: ./
```

### `mount_game`
Installs another Source game's dedicated server with SteamCMD and mounts its content in `garrysmod/cfg/mount.cfg`, so maps and models that need it work. Most RP maps need Counter-Strike: Source.
- `appid`: The App ID of the game's dedicated server. CS:S is `232330`, TF2 is `232250`.
- `path`: Where to install it, inside the server folder.
- `game`: The game's content folder inside that install, which is also the name used in `mount.cfg`: `cstrike` for CS:S, `tf` for TF2.
- `validate`: *(optional)* Same as above.
```yaml
- action: mount_game
  appid: 232330
  path: ./mounts/css
  game: cstrike
```

### `workshop_add`
Adds Workshop items or collections to gmAdmin's Workshop list. gmAdmin downloads and extracts them into `garrysmod/addons/ws_<id>` when the server starts (and updates them on every start while auto-update is on). Collections are expanded into their items.
- `ids`: A list of Workshop IDs or links.
- `clientDownload`: *(optional)* Make players download them when they join (`resource.AddWorkshop`). Default `true`.
```yaml
- action: workshop_add
  ids: [557962238, 557962280]
  clientDownload: true
```

> If you'd rather use a Workshop collection the classic way (`+host_workshop_collection`), set `workshopCollection` in `$gameSettings` and `$steamRequired: true`, because that needs a Steam Web API key.

### `download_github`
Downloads a GitHub repository with an optional reference (branch, tag, commit hash) or subpath.  
If the directory structure does not exist, it is created.
- `src`: The repository to be downloaded. This can be an URL or `repo_owner/repo_name`.
- `ref`: *(optional)* The git reference to be downloaded. This can be a branch, a tag, or a commit hash. If none is set, the recipe engine will query GitHub's API to get the default branch name (usually `master` or `main`).
- `subpath`: *(optional)* When specified, copies a subpath of the repository.
- `dest`: The destination path for the downloaded file.
> Note: If you have more than 30 of this action, it is recommended to set the ref, otherwise users will may end up getting download errors (401/403 instead of 429) due to the number of times gmAdmin calls the GitHub API.
```yaml
# Example with subpath and reference
- action: download_github
  src: https://github.com/MightyX3N/OpenRP
  ref: main
  subpath: openrp
  dest: ./garrysmod/gamemodes/openrp

# Simple example
- action: download_github
  src: TeamUlysses/ulib
  dest: ./garrysmod/addons/ulib
```

### `download_file`
Downloads a file to a specific path.  
- `url`: The URL of the file.
- `path`: The destination path for the downloaded file. This must be a file name and not a path.
```yaml
- action: download_file
  url: https://github.com/TeamUlysses/ulib/archive/master.zip
  path: ./tmp/ulib.zip
```

### `unzip`
Extracts a ZIP file to a target folder. This will not work for tar files.  
- `src`: The source path.
- `dest`: The destination path.
```yaml
- action: unzip
  src: ./tmp/ulib.zip
  dest: ./tmp
```

### `move_path`
Moves a file or directory. The directory can have contents.
This is an implementation of [fs-extra.move()](https://github.com/jprichardson/node-fs-extra/blob/HEAD/docs/move.md).
- `src`: The source path. This can be either a file or a folder. Cannot be the root path (`./`).
- `dest`: The destination path. Cannot be the root path (`./`).
- `overwrite`: *(optional, boolean)* When set to true, it will replace the destination path if it already exists.
```yaml
- action: move_path
  src: ./tmp/ulib-master
  dest: ./garrysmod/addons/ulib
  overwrite: true
```

### `copy_path`
Copy a file or directory. The directory can have contents.
This is an implementation of [fs-extra.copy()](https://github.com/jprichardson/node-fs-extra/blob/HEAD/docs/copy.md).
- `src`: The source path. Note that if `src` is a directory it will copy everything inside of this directory, not the entire directory itself.
- `dest`: The destination path. Note that if `src` is a file, `dest` cannot be a directory.
- `overwrite`: *(optional, boolean)* When set to `true`, overwrite existing file or directory, default is `true`. Note that the copy operation will silently fail if you set this to `false` and the destination exists. Use the `errorOnExist` option to change this behavior.
- `errorOnExist`: *(optional, boolean)* When overwrite is `false` and the destination exists, throw an error. Default is `false`.
```yaml
- action: copy_path
  src: ./tmp/ulib-master/
  dest: ./garrysmod/addons/ulib
```

### `remove_path`
Removes a file or directory. The directory can have contents. If the path does not exist, silently does nothing.
This is an implementation of [fs-extra.remove()](https://github.com/jprichardson/node-fs-extra/blob/HEAD/docs/remove.md).
- `path`: The path to be removed. Cannot be the root path (`./`).
```yaml
- action: remove_path
  path: ./tmp
```

### `ensure_dir`
Ensures that the directory exists. If the directory structure does not exist, it is created.
This is an implementation of [fs-extra.ensureDir()](https://github.com/jprichardson/node-fs-extra/blob/HEAD/docs/ensureDir.md).
- `path`: The path to be created. Cannot be the root path (`./`).
```yaml
- action: ensure_dir
  path: ./garrysmod/addons/darkrpmodification
```

### `write_file`
Writes or appends data to a file. If not in the append mode, the file will be overwritten and the directory structure will be created if it doesn't exists.
This is an implementation of [fs-extra.outputFile()](https://github.com/jprichardson/node-fs-extra/blob/HEAD/docs/outputFile.md) and Node's default `fs.appendFile()`.
- `file`: The path of the file to be written to.
- `append`: *(optional, boolean)* When set to true, the data will be appended to the end of the target file instead of overwriting everything.
- `data`: The data to be written to the target path.
```yaml
# Append example
- action: write_file
  file: ./garrysmod/cfg/server.cfg
  append: true
  data: |
    ensure example1
    ensure example2

# Write file example
- action: write_file
  file: ./doesntexist/config.json
  data: |
    {
        "someVariable": true,
        "heyLookAnArray": [123, 456]
    }
```

### `replace_string`
Replaces a string in the target file or files array based on a search string and/or context variables.
- `file`: String or array containing the file(s) to be checked for the replacer string.
- `mode`: *(optional)* Specify the behavior of the replacer.
  - `template`: *(default)* The `replace` string option processed for context variables in the `{{varName}}` format.
  - `all_vars`: All variables (`{{varName}}`) will be replaced in the target file. The `search` and `replace` options will be ignored.
  - `literal`: Normal string search/replace without any vars
- `search`: The String to be searched for.
- `replace`: The String that will replace the `search` one.
```yaml
# Single file - template mode is implicit
- action: replace_string
  file: ./garrysmod/cfg/server.cfg
  search: 'FXServer, but unconfigured'
  replace: '{{serverName}} built with {{recipeName}} by {{recipeAuthor}}!'

# Multiple files
- action: replace_string
  mode: all_vars
  file: 
    - ./garrysmod/cfg/autoexec.cfg
    - ./something/config.json

# Replace all variables
- action: replace_string
  file: ./configs.cfg
  search: 'omg_replace_this'
  replace: 'got_it!'
```

### `connect_database`
Connects to a MySQL/MariaDB server and creates a database if the dbName variable is null.  
You need to execute this action before the `query_database` to prepare the deployer context.  
This action does not have any direct attributes attached to it. Instead it uses Context Variables set in the deployer step 2 (user input).
```yaml
# Yes, that's just it
- action: connect_database
```

### `query_database`
Runs a SQL query in the previously connected database.  
This query can be a file path **OR** a string, but not both at the same time!  
You need to execute the `connect_database` before this action.
- `file`: The path of the SQL file to be executed.
- `query`: The query string to be executed.
```yaml
# Running a query from a file
- action: query_database
  file: ./tmp/create_tables.sql

# Running a query from a string
- action: query_database
  query: |
    CREATE TABLE IF NOT EXISTS `users` (
        `id` int(10) unsigned NOT NULL,
        `name` tinytext NOT NULL
    );
    INSERT INTO `users` (`name`) VALUES ('tabarra');
```

### `load_vars`
Loads variables from a JSON file to the deployer context.
- `src`: The path of the JSON file to be loaded.
```yaml
- action: load_vars
  src: ./toload.json
```
