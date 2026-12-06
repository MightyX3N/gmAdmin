import { txEnv, txHostConfig } from '@core/globalData';
import got from 'got';

export default got.extend({
    timeout: {
        request: 5000
    },
    headers: {
        'User-Agent': `gmAdmin ${txEnv.txaVersion} (+https://github.com/MightyX3N/gmAdmin)`,
    },
    localAddress: txHostConfig.netInterface,
});
