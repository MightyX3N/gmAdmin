import path from 'node:path';
import { txEnv, txHostConfig } from '@core/globalData';
import { getSetting } from './db';

/**
 * Hosting settings (nodes, game library) inside gmAdmin
 */
const env = process.env;
export const hostingConfig = {
    get port() {
        return txHostConfig.txaPort;
    },
    /** gmAdmin's own data (hosting.sqlite, install logs) */
    get dataDir() {
        return path.join(txEnv.baseProfilePath, 'data');
    },
    /** The game library (eggs) shipped with gmAdmin */
    get eggsDir() {
        return path.resolve(env.GMADMIN_EGGS_DIR ?? path.join(txEnv.txaPath, 'eggs'));
    },
    /** The address nodes (Wings) and people use to reach gmAdmin */
    /** the port the panel listens on */
    panelPort: () => txHostConfig.txaPort,
    publicUrl: () => (getSetting('public_url') || env.GMADMIN_PUBLIC_URL || `http://localhost:${txHostConfig.txaPort}`).replace(/\/+$/, ''),
};
