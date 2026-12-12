# Plugins

Plugins (called extensions in the panel) extend gmAdmin. A plugin is installed once, for all servers: every server runs its own copy of it. A plugin can:
- add pages to the panel (shown in the server sidebar),
- add API routes for those pages,
- add recipe tasks,
- ship a Garry's Mod addon that gmAdmin installs into the server,
- send events to Lua and receive events from Lua,
- add support for other games.

Manage them in **Host area → Extensions**: Get extensions (the verified list, or a link), Upload (a `.zip`), Turn off/on, Remove. Installing, removing and turning plugins on or off needs `all_permissions`, and applies to every server at once.

> [!CAUTION]
> Plugins run inside gmAdmin with full access to it and to the server files. Only install plugins you trust. Plugins that aren't on the verified list need the "I understand the risk" box ticked.

A complete working example is in [`examples/plugins/hello-world`](../examples/plugins/hello-world).


## Installing

- **Verified plugins:** listed under Get extensions with an Add button. The list comes from [`plugins/verified.json`](../plugins/verified.json) in the gmAdmin repo, so new entries show up without updating gmAdmin. Each entry is installed from the `gmadmin-plugin.zip` asset of its GitHub repo's latest release.
- **From GitHub:** type `owner/repo` (or the repo's URL). gmAdmin downloads the latest release's zip asset (one named like `gmadmin-plugin*.zip`, otherwise the first `.zip`).
- **From a zip URL:** any `https://...zip` link.
- **Upload:** a plugin `.zip` from your computer.

Installing a plugin that is already installed updates it. Plugin files go in `<data folder>/<profile>/plugins/<id>/` (the main profile, shared by all servers), and each server's copy keeps its own data in that server's `data/plugins/<id>/` (kept when the plugin is removed).

To add your plugin to the verified list, open a pull request that adds it to `plugins/verified.json`.


## Plugin layout

```
my-plugin/
├── plugin.json        manifest (required)
├── index.js           entry point (CommonJS)
├── web/
│   └── index.html     a panel page
└── gmod/              optional Garry's Mod addon (lua/, materials/...)
    └── lua/autorun/server/my_plugin.lua
```

The zip can have these files at its root or inside one folder.

### `plugin.json`

```json
{
    "id": "my-plugin",
    "name": "My Plugin",
    "version": "1.0.0",
    "description": "What it does, in one line.",
    "author": "You",
    "homepage": "https://github.com/you/my-plugin",
    "main": "index.js",
    "pages": [
        { "id": "main", "title": "My Plugin", "path": "web/index.html" }
    ],
    "gmodAddon": "gmod"
}
```

- `id`: lowercase letters, numbers, `-` and `_`. Must match the folder name.
- `main`: *(optional)* The entry file. Without it, the plugin can still ship pages and a Lua addon.
- `pages`: *(optional)* Panel pages. Each becomes a link in the server sidebar and opens at `/plugin/<id>/<pageId>`.
- `games`: *(optional)* A list of games the plugin is for: a game's name in the game library (like `"Garrys Mod"`) or a game adapter id (like `"gmod"`). On servers of other games it doesn't run and its pages don't show. Leave it out for every server.
- `global`: *(optional)* `true`: the extension runs once for all of gmAdmin instead of once per server. Use it for things about accounts, the shop, tunnels and apps. Global extensions can have public addresses (`registerHook`) and get `api.payments`, `api.shop`, `api.tunnels`, `api.discord` and `api.players`.
- A page's `place`: *(optional)* `"credits"` keeps a global extension's settings page out of the server's menu: it opens from its card in **Host area → Extensions** (Settings). The page tells its frame how tall it is by itself.
- `gmodAddon`: *(optional)* A folder that gmAdmin copies to `garrysmod/addons/gmadmin_plugin_<id>` every time the server starts (and removes when the plugin is disabled or removed).


## The entry file

`main` must export a `register(api)` function. gmAdmin calls it when the plugin loads.

```js
exports.register = (api) => {
    api.log(`${api.plugin.id} v${api.plugin.version} loaded`);

    // GET /plugins/my-plugin/api/status
    api.registerRoute('GET', 'status', (ctx) => ({
        online: api.isServerOnline(),
        players: api.getPlayers().length,
        admin: ctx.admin.name,
    }));
};
```

### `api`

| Member | Description |
| --- | --- |
| `api.plugin` | `{ id, version, dir, dataPath }`. `dataPath` is a folder for the plugin's own files. |
| `api.gmAdminVersion` | The gmAdmin version string. |
| `api.log(...)`, `api.warn(...)`, `api.error(...)` | Write to gmAdmin's console, tagged with the plugin id. |
| `api.registerRoute(method, subpath, handler, { permission })` | Adds `GET` or `POST` `/plugins/<id>/api/<subpath>`. Only logged-in admins can call it. With `permission` set, the admin also needs that permission ([list](permissions.md)). `handler(ctx)` returns the JSON to send (it can be async). `ctx.admin.name` is the admin, `ctx.request.body` the POST body, `ctx.query` the query string. |
| `api.registerRecipeTask(name, { validate, script })` | Adds a recipe action called `<id>_<name>` (dashes become underscores). `validate(options)` returns true if the options are fine. `script(options, vars)` returns the shell (POSIX `sh`) that does the work: it runs on the node in the server's install container, after the game's install, with the server's folder at `/mnt/server`. `vars.serverName` is the server's name. See [recipe.md](recipe.md). |
| `api.onServerEvent(handler)` | `handler(data)` runs when Lua calls `GMADMIN.SendPluginEvent("<id>", data)`. |
| `api.sendServerEvent(name, data)` | Fires the Lua hook `gmAdmin_Event_plugin_<id>_<name>` with `data` (dashes become underscores). Returns `false` if the server is offline. |
| `api.runCommand(command)` | Runs a console command on the server. |
| `api.getPlayers()` | The players online: `{ netid, displayName, pureName, license }[]`. `netid` is the player's UserID in Lua and `license` is their SteamID64. |
| `api.isServerOnline()` | Whether the server process is running. |
| `api.getServerPath()` | The server folder. |
| `api.map.getWaypoint(netid)` | The player's waypoint `{ x, y, z, label, source }`, or `null`. Waypoints come from the game's map addons (see [lua.md](lua.md#map-api)). |
| `api.map.getWaypoints()` | All waypoints, by netid. |
| `api.map.setWaypoint(netid, point)` | Sets a player's waypoint (`{ x, y, z, label }`, or `null` to clear it). The game gets it right away (Lua hook `gmAdmin_WaypointChanged`, source `plugin:<id>`), so Teleport: Waypoint goes there. |
| `api.map.onWaypoint(handler)` | `handler(netid, point, source)` runs when any waypoint changes (`point` is `null` when cleared). Returns a function that stops it; it stops by itself when the plugin unloads. |
| `api.registerGameAdapter(adapter)` | Adds another game (see below). |
| `api.shop` | *(global)* The shop by part: `payments.register(gateway)` (a way to pay at checkout, see below), `payments.orderPaid/orderFailed/renewed/renewFailed`, `on(fn)` (shop events), `settings()`, `money(cents)`. |
| `api.tunnels.register({ id, name, carries, make, remove, hint? })` | *(global)* A way to reach servers, apps and gmAdmin. `carries`: `['tcp', 'udp', 'http']` (some of them). `make(target)` makes or updates the tunnel and returns `{ address }` (`https://…` for a page, `host:port` for TCP/UDP); `remove(target)` removes it. `target` is `{ key, nodeId, port, proto, name, hostname? }`. The host turns it on per node (Nodes → Ways to reach it); then it shows on Address pages and in Settings → Reach gmAdmin from anywhere. |
| `api.discord.register({ key, label, hint?, forApps?(app) })`, `api.discord.send(appId, key, text)` | *(global)* Something more the Discord bot can send for apps: it shows on an app's Discord page → More (only for apps `forApps({ id, name, storeId })` says yes to), and `send` posts it only when the app's owner turned it on. |
| `api.players.check(appId, who)`, `api.players.saw(appId, who)` | *(global)* For apps without Sign in with gmAdmin: may this account use the app (`{ allowed, known, why }`: banned, allow list), and add someone to its Players. |
| `api.ui.register({ where: 'host', id, label })` | A link to one of the extension's pages on its card in Host area → Extensions. |
| `api.onShutdown(handler)` | Runs when the plugin is disabled, reloaded or removed, or gmAdmin stops. Clear timers here. |

Plugins can `require()` Node's built-in modules and anything they bundle in their folder.


## Payment extensions

The shop (Host area → Shop, see [hosting.md](hosting.md#the-shop)) takes payments with Stripe, PayPal and the credits wallet. A global extension (`"global": true`) adds more:

**A way to pay at checkout** (like Mollie):

```js
exports.register = (api) => {
    api.shop.payments.register({
        id: 'mollie', name: 'Mollie', takes: 'money',          // or 'credits'
        ready: () => !!settings.key,
        //an order to pay: either paid now ({ paid: true, ref }), or an address to send the buyer to ({ redirect })
        //order: { id, what, amount (cents), credits, … }; o: { user, returnUrl, renews, period }
        checkout: async (order, o) => ({ redirect: await makePayment(order, o.returnUrl) }),
        charge: async (sub, amount, what) => true,             // optional: a renewal, for gateways that don't renew by themselves
        cancel: async (sub) => { /* … */ },                    // optional
        refund: async (order) => { /* … */ },                  // optional: Refund in Orders
    });
    //the payment service says it's paid: POST /plugins/<id>/hook/webhook (no login)
    api.registerHook('POST', 'webhook', async (req) => {
        const p = await checkWithService(req.body.id);         // never trust the body alone
        if (p.status === 'paid') api.shop.payments.orderPaid(Number(p.metadata.order), p.id);
        return { ok: true };
    });
};
```

**Credits from a service without a checkout** (like Ko-fi): find the account and put credits in its wallet; what can't be matched waits in Shop → Ways to pay → Payments not matched.

```js
api.registerHook('POST', 'webhook', async (req) => {
    const p = JSON.parse(req.body.data);
    const account = api.payments.findAccount({ email: p.email, text: p.message });   // or { discordId }, { code }
    if (!account) { api.payments.unmatched({ from: p.from_name, contact: p.email, paid: `${p.amount} ${p.currency}`, reason: 'No account has that email', gives: { credits: 500 }, ref: p.message_id }); return { ok: true }; }
    await api.payments.addCredits(account.id, 500, { what: `Ko-fi ${p.amount}`, ref: p.message_id });   // false if this ref was counted before
    return { ok: true };
});
```

`api.payments` also has `settings()` (the currency, and what credits are called), `money(cents)`, `credits(n)`, `balance(accountId)`, `order(id)` and `on(fn)` (shop events: paid, renewed, changed, failed, cancelled, refunded, credits).

## Pages

A page is an HTML file served inside the panel (in an iframe), with the panel's theme around it. gmAdmin adds a `window.gmAdmin` object before your scripts run:

```js
window.gmAdmin = {
    pluginId: 'my-plugin',
    apiBase: '/plugins/my-plugin/api/',
    csrfToken: '...',
    admin: 'admin name',
    permissions: ['all_permissions'],
};
```

Call your routes with the CSRF token:

```js
const res = await fetch(gmAdmin.apiBase + 'click', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-TxAdmin-CsrfToken': gmAdmin.csrfToken },
    body: JSON.stringify({}),
});
const data = await res.json();
```

Pages can load other files from the plugin folder with relative paths (`style.css`, `app.js`), they're served from `/plugins/<id>/page/`.
Use relative sizes and flex/grid so pages work at any width, like the rest of the panel.


## Talking to Lua

From Lua to the plugin:
```lua
GMADMIN.SendPluginEvent("my-plugin", { reason = "round ended", winner = ply:Nick() })
```
```js
api.onServerEvent((data) => api.log(`round ended, ${data.winner} won`));
```

From the plugin to Lua:
```js
api.sendServerEvent('reward', { steamId: '76561197960287930', amount: 100 });
```
```lua
hook.Add("gmAdmin_Event_plugin_my_plugin_reward", "MyPlugin", function(data)
    local ply = player.GetBySteamID64(data.steamId)
    if IsValid(ply) then ply:ChatPrint("You got " .. data.amount) end
end)
```

Events are queued and sent in batches, so expect up to a second of delay. More Lua functions are in [lua.md](lua.md).


## Adding another game

A game adapter tells gmAdmin how to run and watch a game server. Garry's Mod's is in [`core/modules/GameAdapters/gmod`](../core/modules/GameAdapters/gmod/index.ts), and the full interface with comments is in [`core/modules/GameAdapters/types.ts`](../core/modules/GameAdapters/types.ts).

The main parts:
- `id`, `name`, `description`, `defaultCfgPath`, `serverAppId` (SteamCMD app id, for **Update files**).
- `capabilities`: which gmAdmin features work with this game (player list, join checks, in-game menu, addons, Workshop, CFG editor, heartbeats...). The Addons, Workshop and CFG Editor links are hidden for games without those capabilities.
- `settings`: the fields in *Settings > Game Server* (`string`, `number`, `boolean` or `secret`). Use the keys `port`, `ip` and `maxPlayers` for those, so host limits (`TXHOST_FXS_PORT`, `TXHOST_INTERFACE`, `TXHOST_MAX_SLOTS`) apply automatically.
- `validateServerFolder(path)`: returns an error message if the folder isn't a server.
- `getSpawnVariables(ctx)`: the command, arguments, working folder and environment to start the server.
- `formatCommand(cmd)`: turns a console command into what goes to the server's stdin.
- `healthCheck(ctx)`: is the server answering?
- `quitCommand`, `bootTimeoutSeconds`, and optional hooks like `beforeSpawn`, `transformOutput`, `formatEvent` and `getServerInfo`.

Once registered, the game shows up in *Settings > Game Server*.
Games without heartbeats count a successful `healthCheck` as one, so the server is still restarted if it stops answering.
