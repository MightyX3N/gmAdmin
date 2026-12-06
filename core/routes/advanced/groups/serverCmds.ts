import { SYM_SYSTEM_AUTHOR } from "@lib/symbols";
import type { AdvancedCommandHandler } from "../runCommand";
import { mdCodeBlock, parseFiniteIntString } from "@lib/misc";


const forceUpdateMutableConvars: AdvancedCommandHandler = async (ctx, args) => {
    const convarList = await txCore.fxRunner.updateMutableConvars();
    if (!convarList) {
        return {
            type: 'md',
            data: `Failed to send the settings.\nCheck the terminal for more details.`,
        }
    }
    const lines = Object.entries(convarList).map(([key, value]) => `${key} = ${JSON.stringify(value)}`);
    return {
        type: 'md',
        data: [
            '## Settings sent to the game server:',
            mdCodeBlock(lines.join('\n'), 'txt'),
        ].join('\n'),
    }
}


const safelyRestartMonitorResource: AdvancedCommandHandler = async (ctx, args) => {
    //Rewrites the runtime file (new token) and tells the companion addon to read it again
    try {
        const { writeRuntimeFile } = await import('@modules/GameAdapters/gmod/companion');
        const { getSpawnContext } = await import('@modules/FxRunner/utils');
        await writeRuntimeFile(getSpawnContext());
    } catch (error) {
        return {
            type: 'md',
            data: `Failed to write the runtime file: ${(error as Error).message}`,
        }
    }
    const sent = txCore.fxRunner.sendEvent('reloadRuntime', {});
    return {
        type: 'md',
        data: sent ? 'Companion addon told to reload its connection settings.' : 'The server is not running.',
    }
}


const forceReauthRecentPlayers: AdvancedCommandHandler = async (ctx, args) => {
    const numPlayers = parseFiniteIntString(args) ?? 10;
    if (numPlayers < 1) {
        return {
            type: 'md',
            data: `Invalid argument: ${args}`,
        }
    }
    const netIds = txCore.fxPlayerlist.getPlayerList().map((p) => p.netid).slice(-numPlayers);
    txCore.fxRunner.sendEvent('adminsUpdated', netIds);
    return {
        type: 'md',
        data: `Refreshed players with NetIDs: ${netIds.join(', ')}`,
    }
}


export default {
    forceUpdateMutableConvars,
    safelyRestartMonitorResource,
    forceReauthRecentPlayers,
}
