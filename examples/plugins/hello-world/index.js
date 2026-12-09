// gmAdmin plugin entry (CommonJS). gmAdmin calls register(api) when the plugin loads.
// See docs/plugins.md for everything api can do.

const fs = require('node:fs');
const path = require('node:path');

exports.register = (api) => {
    const counterFile = path.join(api.plugin.dataPath, 'clicks.json');
    const readClicks = () => {
        try { return JSON.parse(fs.readFileSync(counterFile, 'utf8')).clicks ?? 0; } catch { return 0; }
    };
    let lastFromServer = null;

    // GET /plugins/hello-world/api/status
    api.registerRoute('GET', 'status', (ctx) => ({
        clicks: readClicks(),
        serverOnline: api.isServerOnline(),
        players: api.getPlayers().map((p) => p.displayName),
        lastFromServer,
        admin: ctx.admin.name,
    }));

    // POST /plugins/hello-world/api/click  (needs the 'announcement' permission)
    api.registerRoute('POST', 'click', (ctx) => {
        const clicks = readClicks() + 1;
        fs.writeFileSync(counterFile, JSON.stringify({ clicks }));
        // Fires the gmAdmin_Event_plugin_hello_world_click hook in Lua
        api.sendServerEvent('click', { clicks, by: ctx.admin.name });
        return { clicks };
    }, { permission: 'announcement' });

    // Data sent from Lua with GMADMIN.SendPluginEvent("hello-world", {...})
    api.onServerEvent((data) => {
        lastFromServer = { ...data, receivedAt: Date.now() };
        api.log(`Got a message from the server: ${JSON.stringify(data)}`);
    });

    //recipe step `action: hello_world_greet`: writes a greeting file into the server's folder
    api.registerRecipeTask('greet', {
        validate: (options) => typeof options.name === 'string' && /^[\w .-]{1,64}$/.test(options.name),
        script: (options) => `echo "Hello, ${options.name}!" > /mnt/server/hello.txt`,
    });

    api.log('Hello World plugin loaded.');
};
