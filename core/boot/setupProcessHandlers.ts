import { txDevEnv } from "@core/globalData";
import consoleFactory from "@lib/console";
const console = consoleFactory('ProcessHandlers');


export default function setupProcessHandlers() {
    //Handle any stdio error
    process.stdin.on('error', (data) => { });

    //Started by the gmAdmin Hub (inside a Wings container): what's typed in the hub's
    //console comes in on stdin and goes to the game server
    if (process.env.GMADMIN_HUB_SECRET) {
        let buffer = '';
        process.stdin.setEncoding('utf8');
        process.stdin.on('data', (chunk: string) => {
            buffer += chunk;
            const lines = buffer.split(/\r?\n/);
            buffer = lines.pop() ?? '';
            for (const line of lines) {
                const cmd = line.trim();
                if (!cmd) continue;
                try {
                    if (!txCore?.fxRunner?.sendRawCommand(cmd, 'Hub console')) {
                        console.warn('The game server is not running, the command was not sent.');
                    }
                } catch (error) { }
            }
        });
    }
    process.stdout.on('error', (data) => { });
    process.stderr.on('error', (data) => { });

    //Handling warnings (ignoring some)
    Error.stackTraceLimit = 25;
    process.removeAllListeners('warning'); //FIXME: this causes errors in Bun
    process.on('warning', (warning) => {
        //totally ignoring the warning, we know this is bad and shouldn't happen
        if (warning.name === 'UnhandledPromiseRejectionWarning') return;

        if (warning.name !== 'ExperimentalWarning' || txDevEnv.ENABLED) {
            console.verbose.dir(warning, { multilineError: true });
        }
    });

    //Handle "the unexpected"
    process.on('unhandledRejection', (err: Error) => {
        //We are handling this inside the DiscordBot component
        if (err.message === 'Used disallowed intents') return;

        console.error('Ohh nooooo - unhandledRejection');
        console.dir(err);
    });
    process.on('uncaughtException', function (err: Error) {
        console.error('Ohh nooooo - uncaughtException');
        console.error(err.message);
        console.dir(err.stack);
    });
}
