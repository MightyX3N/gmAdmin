const modulename = 'UpdateChecker';
import got from '@lib/got';
import { txEnv } from '@core/globalData';
import consoleFactory from '@lib/console';
import { UpdateDataType } from '@shared/otherTypes';
import { UpdateAvailableEventType } from '@shared/socketioTypes';
const console = consoleFactory(modulename);

const RELEASES_URL = 'https://api.github.com/repos/MightyX3N/gmAdmin/releases/latest';

const parseVersion = (v: string) => {
    const [main, pre] = v.replace(/^v/, '').split('-', 2);
    const [major = 0, minor = 0, patch = 0] = main.split('.').map((x) => parseInt(x) || 0);
    return { major, minor, patch, pre };
};


/**
 * Checks the latest gmAdmin release on GitHub every few hours.
 * (gmAdmin used Cfx.re's update api, which is only for txAdmin/FXServer)
 */
export default class UpdateChecker {
    txaUpdateData?: UpdateDataType;
    fxsUpdateData?: UpdateDataType;

    constructor() {
        setTimeout(() => this.checkForUpdates(), 30_000);
        setInterval(() => this.checkForUpdates(), 6 * 60 * 60_000);
    }

    async checkForUpdates() {
        if (txEnv.txaVersion.includes('dev')) return;
        let latestTag: string;
        try {
            const resp = await got(RELEASES_URL, {
                headers: { 'User-Agent': 'gmAdmin', Accept: 'application/vnd.github+json' },
                timeout: { request: 10_000 },
            }).json<any>();
            latestTag = String(resp?.tag_name ?? '');
            if (!latestTag) return;
        } catch (error) {
            console.verbose.warn(`Could not check for updates: ${(error as Error).message}`);
            return;
        }

        const curr = parseVersion(txEnv.txaVersion);
        const latest = parseVersion(latestTag);
        const isNewer = latest.major > curr.major
            || (latest.major === curr.major && latest.minor > curr.minor)
            || (latest.major === curr.major && latest.minor === curr.minor && latest.patch > curr.patch)
            || (latest.major === curr.major && latest.minor === curr.minor && latest.patch === curr.patch && !!curr.pre && !latest.pre);
        if (!isNewer) return;

        this.txaUpdateData = {
            version: latestTag.replace(/^v/, ''),
            isImportant: latest.major !== curr.major || latest.minor !== curr.minor,
        };
        console.warn(`gmAdmin ${this.txaUpdateData.version} is available (you have ${txEnv.txaVersion}).`);
        console.warn('Update: https://github.com/MightyX3N/gmAdmin/releases');
        txCore.webServer.webSocket.pushEvent<UpdateAvailableEventType>('updateAvailable', {
            txadmin: this.txaUpdateData,
        });
    }
};
