/**
 * Sets up gmAdmin for a server made by the gmAdmin Hub (no setup wizard): the server folder,
 * the game and its settings come from the environment Wings gives the container.
 * Settings changed in the panel are kept; the startup and stop commands always follow the hub.
 */
const fs = require('node:fs');
const path = require('node:path');

const env = process.env;
const profile = path.join(env.TXHOST_DATA_PATH, 'default');
const cfgFile = path.join(profile, 'config.json');
fs.mkdirSync(profile, { recursive: true });

let config = {};
try {
    config = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
} catch { }
config.version = config.version ?? 2;
config.general = config.general ?? {};
if (!config.general.serverName && env.GMADMIN_SERVER_NAME) {
    config.general.serverName = env.GMADMIN_SERVER_NAME.slice(0, 63);
}
config.server = config.server ?? {};
config.server.dataPath = '/home/container';
config.server.game = env.GMADMIN_GAME === 'gmod' ? 'gmod' : 'egg';
config.server.autoStart = true;
const settings = config.server.gameSettings ?? {};
if (config.server.game === 'egg') {
    config.server.cfgPath = '.gmadmin-unused.cfg';
    settings.startupCommand = env.GMADMIN_GAME_STARTUP ?? '';
    settings.stopCommand = env.GMADMIN_GAME_STOP ?? '^C';
    settings.doneLines = env.GMADMIN_GAME_DONE ?? '';
    settings.port = Number(env.SERVER_PORT) || 25565;
}
config.server.gameSettings = settings;
fs.writeFileSync(cfgFile, JSON.stringify(config, null, 4));

//The server's owner (as named by the hub) is the panel's first admin, so the game starts right away.
//They always sign in through the hub: the password is a random bcrypt-shaped string that matches nothing.
if (env.GMADMIN_OWNER && !fs.existsSync(path.join(profile, 'admins.json'))) {
    const crypto = require('node:crypto');
    const alphabet = './ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    const bytes = crypto.randomBytes(53);
    const unusable = '$2b$12$' + Array.from(bytes, (b) => alphabet[b % 64]).join('');
    process.env.TXHOST_DEFAULT_ACCOUNT = `${env.GMADMIN_OWNER}::${unusable}`;
}

//Start gmAdmin
process.chdir('/gmadmin/app');
require('/gmadmin/app/core/index.js');
