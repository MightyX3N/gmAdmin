/**
 * A pool's SQL server: MariaDB (the official image, GPL-2.0), installed as an app in the pool, so it uses the pool's
 * memory and disk. It is published only on the node's private address (the gateway of the game servers' Docker
 * network), so every server and app on the node can reach it and the internet can't; only databases of its own pool
 * are made on it, each with a user that only reaches that database. Its root password is only in its container
 * (gmAdmin's statements and Adminer sign in with it there), never sent to the browser.
 */
import crypto from 'node:crypto';
import consoleFactory from '@lib/console';
import { all, one, run } from './db';
import { UserError, getNode, type UserRow } from './servers';
import { checkRoom, getPool, privateAddressOf, privatePort, type PoolRow } from './nodePools';
import { agentRequest } from './agent';
import { newAppUuid, saveApp, type AppRow } from './apps';
const console = consoleFactory('Hosting:PoolSql');

export const SQL_STORE_ID = 'gmadmin-sql';
const SQL_IMAGE = 'mariadb:11.4';
/** what it starts with: MariaDB's own small settings fit in this */
const START = { memory: 512, disk: 2048 };

export const sqlAppOf = (poolId: number) => one<AppRow>('SELECT * FROM apps WHERE pool_id = ? AND store_id = ? ORDER BY id LIMIT 1', poolId, SQL_STORE_ID);
const addressOf = (app: AppRow) => one<{ ip: string, port: number }>('SELECT ip, port FROM allocations WHERE app_id = ? ORDER BY id LIMIT 1', app.id);

/** Installs the pool's SQL server (Databases → Install SQL server) */
export const installPoolSql = async (user: UserRow, pool: PoolRow) => {
    if (pool.user_id !== user.id) throw new UserError('That pool isn\'t yours.');
    if (!pool.sql) throw new UserError(`${pool.label}'s plan doesn't include a SQL server.`);
    if (sqlAppOf(pool.id)) throw new UserError(`${pool.label} has a SQL server already.`);
    checkRoom(pool, { memory: START.memory, disk: START.disk, items: 1 });
    const node = getNode(pool.node_id!);
    if (!node) throw new UserError('The node of that pool isn\'t there any more.');
    const ip = await privateAddressOf(node);
    if (!ip) throw new UserError('This node can\'t run a SQL server for pools (it has no gmAdmin agent).');
    const alloc = privatePort(pool, ip);
    const root = crypto.randomBytes(24).toString('base64url');
    //the official image's own settings; its data in a volume of the app
    const compose = `services:
  db:
    image: ${SQL_IMAGE}
    restart: unless-stopped
    environment:
      MARIADB_ROOT_PASSWORD: "${root}"
      MARIADB_AUTO_UPGRADE: "1"
    ports:
      - "${ip}:${alloc.port}:3306"
    volumes:
      - data:/var/lib/mysql
    healthcheck:
      test: ["CMD", "healthcheck.sh", "--connect", "--innodb_initialized"]
      interval: 10s
      retries: 10
volumes:
  data:
`;
    try {
        const out = await agentRequest<{ job: string, appId: string }>(node, 'POST', '/api/custom', {
            name: 'SQL server', compose, page: { kind: 'none' }, folders: {}, env: {}, files: {}, net: 'home', tell: [], outside: [],
            limits: { memoryMb: START.memory, cpuPercent: 0 }, mounts: [], account: user.is_admin ? '' : user.uuid,
        }, 120_000);
        const app = saveApp({
            uuid: newAppUuid(), name: 'SQL server', kind_name: 'MariaDB', owner_id: user.id, node_id: node.id, agent_id: out.appId, store_id: SQL_STORE_ID,
            subscription_id: null, memory: START.memory, disk: START.disk, cpu: 0, pool_id: pool.id, host_owned: 0,
        });
        run('UPDATE allocations SET app_id = ? WHERE id = ?', app.id, alloc.id);
        return { id: app.uuid, job: out.job };
    } catch (error) {
        run('DELETE FROM allocations WHERE id = ?', alloc.id);
        throw error;
    }
};

/** Runs SQL as root in the pool's SQL server (only gmAdmin's own statements, names checked first) */
const rootSql = async (app: AppRow, sql: string) => {
    const node = getNode(app.node_id)!;
    //the statements on its input, signed in with the password its container has
    const out = await agentRequest<{ code: number, out: string }>(node, 'POST', `/api/apps/${encodeURIComponent(app.agent_id)}/exec`, {
        service: 'db', cmd: ['sh', '-c', 'MYSQL_PWD="$MARIADB_ROOT_PASSWORD" exec mariadb -uroot -N -B'], stdin: sql, timeout: 60,
    }, 90_000);
    if (out.code !== 0) throw new UserError(`The SQL server said: ${out.out.trim().slice(0, 300) || 'it isn\'t running'}`);
    return out.out;
};
const NAME_RE = /^[a-z0-9_]{1,40}$/;
const quote = (s: string) => `'${s.replace(/\\/g, '\\\\').replace(/'/g, '\\\'')}'`;

type DbRow = { id: number, pool_id: number, item_kind: string, item_id: number, name: string, user: string, password: string, created_at: number };
/** A server's or app's databases, with their size */
export const databasesOf = async (kind: 'server' | 'app', itemId: number, poolId: number) => {
    const app = sqlAppOf(poolId);
    const rows = all<DbRow>('SELECT * FROM pool_databases WHERE item_kind = ? AND item_id = ? ORDER BY id', kind, itemId);
    let sizes: Record<string, number> = {};
    if (app && rows.length) {
        try {
            const out = await rootSql(app, `SELECT table_schema, COALESCE(SUM(data_length + index_length), 0) FROM information_schema.tables WHERE table_schema IN (${rows.map((r) => quote(r.name)).join(',')}) GROUP BY table_schema`);
            sizes = Object.fromEntries(out.trim().split('\n').filter(Boolean).map((l) => { const [n, b] = l.split('\t'); return [n, Number(b)]; }));
        } catch { }
    }
    const a = app ? addressOf(app) : null;
    return {
        server: app ? { id: app.uuid, name: app.name, address: a ? `${a.ip}:${a.port}` : null, kind: 'MariaDB' } : null,
        databases: rows.map((r) => ({ id: r.id, name: r.name, user: r.user, bytes: sizes[r.name] ?? 0, createdAt: r.created_at })),
    };
};
/** New database for a server or app: name is what follows its prefix (s<id>_ / a<id>_) */
export const newDatabase = async (kind: 'server' | 'app', itemId: number, poolId: number, name: string) => {
    const app = sqlAppOf(poolId);
    if (!app) throw new UserError('This pool has no SQL server yet.');
    const prefix = `${kind === 'server' ? 's' : 'a'}${itemId}_`;
    const clean = String(name ?? '').toLowerCase().trim();
    if (!/^[a-z0-9_]{1,24}$/.test(clean)) throw new UserError('Use 1 to 24 small letters, numbers or _ for the name.');
    const db = `${prefix}${clean}`;
    const user = `${kind === 'server' ? 'u' : 'v'}${itemId}_${clean}`.slice(0, 32);
    if (!NAME_RE.test(db) || one('SELECT id FROM pool_databases WHERE pool_id = ? AND name = ?', poolId, db)) throw new UserError('That database is there already.');
    const password = crypto.randomBytes(18).toString('base64url');
    await rootSql(app, `CREATE DATABASE \`${db}\`; CREATE USER ${quote(user)}@'%' IDENTIFIED BY ${quote(password)}; GRANT ALL PRIVILEGES ON \`${db}\`.* TO ${quote(user)}@'%'; FLUSH PRIVILEGES;`);
    const { seal } = await import('./secrets');
    const id = Number(run('INSERT INTO pool_databases (pool_id, item_kind, item_id, name, user, password, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)', poolId, kind, itemId, db, user, seal(password), Date.now()).lastInsertRowid);
    return { id, name: db, user };
};
const dbOr404 = (kind: 'server' | 'app', itemId: number, dbId: number) => {
    const row = one<DbRow>('SELECT * FROM pool_databases WHERE id = ? AND item_kind = ? AND item_id = ?', dbId, kind, itemId);
    if (!row) throw new UserError('No such database.');
    return row;
};
/** A database's details for the server's config (its password: only for someone who may manage the server) */
export const databaseDetails = async (kind: 'server' | 'app', itemId: number, dbId: number) => {
    const row = dbOr404(kind, itemId, dbId);
    const app = sqlAppOf(row.pool_id);
    const a = app ? addressOf(app) : null;
    const { unseal } = await import('./secrets');
    return { name: row.name, user: row.user, password: unseal(row.password), address: a ? `${a.ip}:${a.port}` : null, host: a?.ip ?? null, port: a?.port ?? null };
};
export const newDatabasePassword = async (kind: 'server' | 'app', itemId: number, dbId: number) => {
    const row = dbOr404(kind, itemId, dbId);
    const app = sqlAppOf(row.pool_id);
    if (!app) throw new UserError('This pool has no SQL server.');
    const password = crypto.randomBytes(18).toString('base64url');
    await rootSql(app, `ALTER USER ${quote(row.user)}@'%' IDENTIFIED BY ${quote(password)}; FLUSH PRIVILEGES;`);
    const { seal } = await import('./secrets');
    run('UPDATE pool_databases SET password = ? WHERE id = ?', seal(password), row.id);
    return databaseDetails(kind, itemId, dbId);
};
export const deleteDatabase = async (kind: 'server' | 'app', itemId: number, dbId: number) => {
    const row = dbOr404(kind, itemId, dbId);
    const app = sqlAppOf(row.pool_id);
    if (app) await rootSql(app, `DROP DATABASE IF EXISTS \`${row.name}\`; DROP USER IF EXISTS ${quote(row.user)}@'%';`);
    run('DELETE FROM pool_databases WHERE id = ?', row.id);
};
/** A server or app is deleted: its databases go too */
export const dropDatabasesOf = async (kind: 'server' | 'app', itemId: number) => {
    for (const r of all<DbRow>('SELECT * FROM pool_databases WHERE item_kind = ? AND item_id = ?', kind, itemId)) {
        await deleteDatabase(kind, itemId, r.id).catch((error) => {
            console.warn(`Database ${r.name}: ${(error as Error).message}`);
            run('DELETE FROM pool_databases WHERE id = ?', r.id);
        });
    }
};
export const poolOfItem = (kind: 'server' | 'app', itemId: number) => {
    const row = one<{ pool_id: number | null }>(`SELECT pool_id FROM ${kind === 'server' ? 'servers' : 'apps'} WHERE id = ?`, itemId);
    return row?.pool_id ? getPool(row.pool_id) ?? null : null;
};
