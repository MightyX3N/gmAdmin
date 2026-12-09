import { getSetting, setSetting } from './db';
import { serverContext } from '@lib/serverContext';

/**
 * Extensions built into gmAdmin (Host area → Extensions shows them with the installed ones).
 * Discord status: each server's own Discord bot (its Settings → Discord); the host can turn it off for every server.
 */
export const discordStatusOn = () => {
    try {
        return getSetting('ext_discord_status', '1') !== '0';
    } catch {
        return true; //the hosting database isn't open yet
    }
};

export const builtinExtensions = () => ({
    credits: { on: true },
    discord: {
        on: discordStatusOn(),
        //every server runs on a node; the built-in context (main) isn't a server
        servers: serverContext.list().filter((srv) => srv.id !== 'main').map((srv) => serverContext.run(srv, () => ({
            id: srv.id,
            name: txConfig.general.serverName || `Server ${srv.id}`,
            setUp: !!txConfig.discordBot.enabled,
        }))),
    },
});

export const setDiscordStatus = async (on: boolean) => {
    setSetting('ext_discord_status', on ? '1' : '0');
    //every server's bot stops, or starts again with its own settings
    for (const srv of serverContext.list()) {
        await serverContext.run(srv, async () => {
            if (!txConfig.discordBot.enabled) return;
            try {
                await txCore.discordBot.attemptBotReset(on ? {
                    enabled: true,
                    token: txConfig.discordBot.token!,
                    guild: txConfig.discordBot.guild!,
                    warningsChannel: txConfig.discordBot.warningsChannel,
                } : false);
            } catch { /* its own settings are wrong: its Settings page says so when saved */ }
        });
    }
};
