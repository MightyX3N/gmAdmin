import fs from 'node:fs';
import path from 'node:path';
import { getSetting } from './db';

/**
 * Hub settings from the environment (Docker) with sensible defaults
 */
const env = process.env;
export const hubConfig = {
    port: Number(env.HUB_PORT ?? 8000),
    host: env.HUB_HOST ?? '0.0.0.0',
    dataDir: path.resolve(env.HUB_DATA ?? './hub-data'),
    webDir: path.resolve(env.HUB_WEB_DIR ?? path.join(__dirname, 'web')),
    eggsDir: path.resolve(env.HUB_EGGS_DIR ?? path.join(__dirname, 'eggs')),
    //Behind a reverse proxy, trust its X-Forwarded-* headers
    trustProxy: env.HUB_TRUST_PROXY === 'true',
    /** The address nodes (Wings) and people use to reach the hub */
    publicUrl: () => (getSetting('public_url') || env.HUB_PUBLIC_URL || `http://localhost:${env.HUB_PORT ?? 8000}`).replace(/\/+$/, ''),
};

/** Which build is running (written by the build), to see at a glance whether an update arrived */
export const hubBuild: { version: string, commit: string, builtAt: string } = (() => {
    try {
        return JSON.parse(fs.readFileSync(path.join(__dirname, 'build.json'), 'utf8'));
    } catch {
        return { version: 'dev', commit: '', builtAt: '' };
    }
})();
export const hubBuildText = () => `${hubBuild.version}${hubBuild.commit ? ` (${hubBuild.commit})` : ''}${hubBuild.builtAt ? `, built ${hubBuild.builtAt.slice(0, 16).replace('T', ' ')} UTC` : ''}`;
