/**
 * gmAdmin's command line, inside its container: what the `gmadmin` command on the machine runs for the parts that
 * need gmAdmin's own data (install.sh puts that command in /usr/local/bin). gmAdmin isn't running while
 * reset-password changes admins.json (gmAdmin would put its own copy back): the `gmadmin` command stops it first.
 *
 *   node core/cli.js status           servers by state, as JSON
 *   node core/cli.js reset-password <name>
 */
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { GetPasswordHash } from '@lib/passwordHash';

const dataDir = process.env.TXHOST_DATA_PATH || '/data';
const die = (msg: string) => {
    console.error(msg);
    process.exit(1);
};

const status = () => {
    const file = path.join(dataDir, 'default', 'data', 'hosting.sqlite');
    const out: Record<string, unknown> = { servers: { running: 0, stopped: 0, other: 0 }, version: '' };
    try {
        out.version = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'package.json'), 'utf8')).version;
    } catch { }
    if (fs.existsSync(file)) {
        const { DatabaseSync } = process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
        const db = new DatabaseSync(file, { readOnly: true });
        const rows = db.prepare('SELECT state, COUNT(*) AS n FROM servers GROUP BY state').all() as { state: string, n: number }[];
        const s = out.servers as Record<string, number>;
        for (const r of rows) {
            if (['running', 'starting'].includes(r.state)) s.running += r.n;
            else if (['offline', 'stopped', ''].includes(r.state)) s.stopped += r.n;
            else s.other += r.n;
        }
        try {
            out.publicUrl = (db.prepare('SELECT value FROM settings WHERE key = ?').get('public_url') as { value: string } | undefined)?.value ?? null;
        } catch { }
        db.close();
    }
    console.log(JSON.stringify(out));
};

const resetPassword = (name: string | undefined) => {
    if (!name) die('Which account? gmadmin reset-password <name>');
    const file = path.join(dataDir, 'admins.json');
    let admins: { name: string, password_hash: string, password_temporary?: boolean }[];
    try {
        admins = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
        return die(`gmAdmin has no accounts yet (${file}). Open gmAdmin in a browser to make the owner account.`);
    }
    const admin = admins.find((a) => a.name.toLowerCase() === name!.toLowerCase());
    if (!admin) return die(`There is no account called ${name}. Accounts: ${admins.map((a) => a.name).join(', ')}`);
    const password = crypto.randomBytes(9).toString('base64url');
    admin.password_hash = GetPasswordHash(password);
    admin.password_temporary = true;
    fs.writeFileSync(file, JSON.stringify(admins, null, 2), 'utf8');
    console.log(`${admin.name}'s new password: ${password}`);
    console.log('They choose their own after logging in with it.');
};

const [cmd, ...args] = process.argv.slice(2);
if (cmd === 'status') status();
else if (cmd === 'reset-password') resetPassword(args[0]);
else die('node core/cli.js status | reset-password <name>');
