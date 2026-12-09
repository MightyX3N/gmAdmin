const modulename = 'WebServer:FXServerControls';
import { AuthedCtx } from '@modules/WebServer/ctxTypes';
import consoleFactory from '@lib/console';
import { ApiToastResp } from '@shared/genericApiTypes';
import { msToShortishDuration } from '@lib/misc';
import ConfigStore from '@modules/ConfigStore';
import path from 'node:path';
import { sfs } from '@modules/Hosting/serverFs';
const console = consoleFactory(modulename);


/**
 * Handle all the server control actions
 */
export default async function FXServerControls(ctx: AuthedCtx) {
    //Sanity check
    if (typeof ctx.request.body?.action !== 'string') {
        return ctx.utils.error(400, 'Invalid Request');
    }
    const { action } = ctx.request.body;

    //Check permissions
    if (!ctx.admin.testPermission('control.server', modulename)) {
        return ctx.send<ApiToastResp>({
            type: 'error',
            msg: 'You don\'t have permission to execute this action.',
        });
    }

    if (action === 'restart') {
        ctx.admin.logCommand('RESTART SERVER');

        //If too much of a delay, do it async
        const respawnDelay = txCore.fxRunner.restartSpawnDelay;
        if (respawnDelay.ms > 10_000) {
            txCore.fxRunner.restartServer('admin request', ctx.admin.name).catch((e) => { });
            const durationStr = msToShortishDuration(
                respawnDelay.ms,
                { units: ['m', 's', 'ms'] }
            );
            return ctx.send<ApiToastResp>({
                type: 'warning',
                msg: `The server is will restart with delay of ${durationStr}.`
            });
        } else {
            const restartError = await txCore.fxRunner.restartServer('admin request', ctx.admin.name);
            if (restartError !== null) {
                return ctx.send<ApiToastResp>({ type: 'error', md: true, msg: restartError });
            } else {
                return ctx.send<ApiToastResp>({ type: 'success', msg: 'The server is now restarting.' });
            }
        }

    } else if (action === 'stop') {
        if (txCore.fxRunner.isIdle) {
            return ctx.send<ApiToastResp>({ type: 'success', msg: 'The server is already stopped.' });
        }
        ctx.admin.logCommand('STOP SERVER');
        await txCore.fxRunner.killServer('admin request', ctx.admin.name, false);
        return ctx.send<ApiToastResp>({ type: 'success', msg: 'Server stopped.' });

    } else if (action === 'acceptEula') {
        //the game's EULA (Minecraft): accepted by this admin, written where the game reads it, then the server starts
        const dataPath = txConfig.server.dataPath;
        if (!dataPath) return ctx.send<ApiToastResp>({ type: 'error', msg: 'The server has no folder.' });
        try {
            await sfs.writeFile(path.join(dataPath, 'eula.txt'), `#Accepted in gmAdmin by ${ctx.admin.name} on ${new Date().toISOString()}\neula=true\n`);
        } catch (error) {
            return ctx.send<ApiToastResp>({ type: 'error', msg: `Could not write eula.txt: ${(error as Error).message}` });
        }
        ctx.admin.logAction('Accepted the game\'s EULA.');
        txCore.fxMonitor.clearHold();
        if (!txCore.fxRunner.isIdle) return ctx.send<ApiToastResp>({ type: 'success', msg: 'EULA accepted.' });
        const spawnError = await txCore.fxRunner.spawnServer(true);
        if (spawnError !== null) return ctx.send<ApiToastResp>({ type: 'error', md: true, msg: spawnError });
        return ctx.send<ApiToastResp>({ type: 'success', msg: 'EULA accepted. The server is starting.' });

    } else if (action === 'start') {
        if (!txCore.fxRunner.isIdle) {
            return ctx.send<ApiToastResp>({
                type: 'error',
                msg: 'The server is already running. If it\'s not working, press RESTART.'
            });
        }
        ctx.admin.logCommand('START SERVER');
        const spawnError = await txCore.fxRunner.spawnServer(true);
        if (spawnError !== null) {
            return ctx.send<ApiToastResp>({ type: 'error', md: true, msg: spawnError });
        } else {
            return ctx.send<ApiToastResp>({ type: 'success', msg: 'The server is now starting.' });
        }

    } else {
        return ctx.send<ApiToastResp>({
            type: 'error',
            msg: `Unknown control action '${action}'.`,
        });
    }
};
