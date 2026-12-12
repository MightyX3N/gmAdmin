/**
 * Secrets gmAdmin keeps (payment keys, tokens): encrypted in the database with a key only gmAdmin has, in its data
 * folder (readable by gmAdmin alone). They are never sent back to the panel: pages only see whether one is set.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { hostingConfig } from './config';
import { getSetting, setSetting } from './db';

let key: Buffer | null = null;
const theKey = () => {
    if (key) return key;
    const file = path.join(hostingConfig.dataDir, 'secrets.key');
    try {
        key = Buffer.from(fs.readFileSync(file, 'utf8').trim(), 'base64');
    } catch {
        key = crypto.randomBytes(32);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, key.toString('base64'), { mode: 0o600 });
    }
    return key;
};
export const seal = (text: string) => {
    if (!text) return '';
    const iv = crypto.randomBytes(12);
    const c = crypto.createCipheriv('aes-256-gcm', theKey(), iv);
    const enc = Buffer.concat([c.update(text, 'utf8'), c.final()]);
    return `v1:${iv.toString('base64')}:${c.getAuthTag().toString('base64')}:${enc.toString('base64')}`;
};
export const unseal = (sealed: string) => {
    if (!sealed?.startsWith('v1:')) return '';
    try {
        const [, iv, tag, enc] = sealed.split(':');
        const d = crypto.createDecipheriv('aes-256-gcm', theKey(), Buffer.from(iv, 'base64'));
        d.setAuthTag(Buffer.from(tag, 'base64'));
        return Buffer.concat([d.update(Buffer.from(enc, 'base64')), d.final()]).toString('utf8');
    } catch {
        return '';
    }
};
/** A secret setting: saved sealed; reading gives the plain value (for gmAdmin only, never for a page) */
export const setSecret = (name: string, value: string) => setSetting(`secret_${name}`, value ? seal(value) : '');
export const getSecret = (name: string) => unseal(getSetting(`secret_${name}`));
export const hasSecret = (name: string) => !!getSetting(`secret_${name}`);
