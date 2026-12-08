import type { DatabaseSync as DatabaseSyncType } from 'node:sqlite';
//loaded when the database is opened (test runners can't resolve node:sqlite in modules that only import this file)
const loadSqlite = () => process.getBuiltinModule('node:sqlite') as typeof import('node:sqlite');
import fs from 'node:fs';
import path from 'node:path';

/**
 * gmAdmin keeps everything in one SQLite file (node:sqlite, no native modules).
 */
export type Db = DatabaseSyncType;
let db: DatabaseSyncType;

const migrations: string[] = [
    //1: everything
    `
    CREATE TABLE users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uuid TEXT NOT NULL UNIQUE,
        username TEXT NOT NULL UNIQUE COLLATE NOCASE,
        email TEXT NOT NULL UNIQUE COLLATE NOCASE,
        password_hash TEXT NOT NULL,
        is_admin INTEGER NOT NULL DEFAULT 0,
        -- the account's pool; NULL = no limit
        limit_memory INTEGER,
        limit_disk INTEGER,
        limit_cpu INTEGER,
        limit_ports INTEGER,
        can_create INTEGER NOT NULL DEFAULT 1,
        external_id TEXT UNIQUE,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE sessions (
        token_hash TEXT PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        csrf TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        ip TEXT
    );
    CREATE TABLE nodes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uuid TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        fqdn TEXT NOT NULL,
        scheme TEXT NOT NULL DEFAULT 'http',
        daemon_port INTEGER NOT NULL DEFAULT 8080,
        sftp_port INTEGER NOT NULL DEFAULT 2022,
        public_ip TEXT NOT NULL DEFAULT '0.0.0.0',
        token_id TEXT NOT NULL,
        token TEXT NOT NULL,
        memory INTEGER NOT NULL,
        disk INTEGER NOT NULL,
        cpu INTEGER NOT NULL DEFAULT 0,
        accepts_new INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE allocations (
        id INTEGER PRIMARY KEY,
        node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        ip TEXT NOT NULL,
        port INTEGER NOT NULL,
        server_id INTEGER REFERENCES servers(id) ON DELETE SET NULL,
        UNIQUE (node_id, ip, port)
    );
    CREATE TABLE games (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uuid TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        category TEXT NOT NULL DEFAULT 'Other',
        description TEXT NOT NULL DEFAULT '',
        author TEXT NOT NULL DEFAULT '',
        source TEXT NOT NULL DEFAULT '',
        docker_images TEXT NOT NULL,     -- JSON {label: image}
        startup TEXT NOT NULL,
        config_files TEXT NOT NULL DEFAULT '{}',
        config_startup TEXT NOT NULL DEFAULT '{}',
        config_stop TEXT NOT NULL DEFAULT '^C',
        install_script TEXT NOT NULL DEFAULT '',
        install_container TEXT NOT NULL DEFAULT 'ghcr.io/parkervcp/installers:debian',
        install_entrypoint TEXT NOT NULL DEFAULT 'bash',
        variables TEXT NOT NULL DEFAULT '[]', -- JSON
        file_denylist TEXT NOT NULL DEFAULT '[]',
        features TEXT NOT NULL DEFAULT '[]',
        min_memory INTEGER,
        min_disk INTEGER,
        min_cpu INTEGER,
        ports_needed INTEGER NOT NULL DEFAULT 1,
        enabled INTEGER NOT NULL DEFAULT 1,
        gmadmin_panel INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
    );
    CREATE TABLE servers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uuid TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        owner_id INTEGER NOT NULL REFERENCES users(id),
        node_id INTEGER NOT NULL REFERENCES nodes(id),
        game_id INTEGER NOT NULL REFERENCES games(id),
        memory INTEGER NOT NULL,
        disk INTEGER NOT NULL,
        cpu INTEGER NOT NULL,
        image TEXT NOT NULL,
        startup TEXT NOT NULL,
        environment TEXT NOT NULL DEFAULT '{}',
        -- installing, install_failed, suspended, or NULL when ready
        status TEXT,
        -- last state Wings reported: offline, starting, running, stopping
        state TEXT NOT NULL DEFAULT 'offline',
        panel_port INTEGER,
        external_id TEXT UNIQUE,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE api_keys (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        identifier TEXT NOT NULL UNIQUE,
        token_hash TEXT NOT NULL,
        type TEXT NOT NULL, -- application (host admin) or client
        description TEXT NOT NULL DEFAULT '',
        last_used_at INTEGER,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE webhooks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        url TEXT NOT NULL,
        secret TEXT NOT NULL,
        events TEXT NOT NULL DEFAULT '["*"]',
        enabled INTEGER NOT NULL DEFAULT 1,
        description TEXT NOT NULL DEFAULT '',
        last_status TEXT,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE activity (
        id INTEGER PRIMARY KEY,
        user_id INTEGER,
        server_id INTEGER,
        event TEXT NOT NULL,
        details TEXT NOT NULL DEFAULT '',
        ip TEXT,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
    );
    `,
    //2: per-server secret for signing in to the server's own gmAdmin panel
    `ALTER TABLE servers ADD COLUMN panel_secret TEXT;`,
    //3: the node on gmAdmin's own machine (Wings set up by gmAdmin)
    `ALTER TABLE nodes ADD COLUMN local INTEGER NOT NULL DEFAULT 0;`,
    //4: gmAdmin itself runs the servers: which gmAdmin server a hosted server is, and the start command gmAdmin gives Wings
    `ALTER TABLE servers ADD COLUMN gm_server_id TEXT;
     ALTER TABLE servers ADD COLUMN startup_override TEXT;`,
    //5: the gmAdmin address a node's config was made with (Wings only takes the console from that origin)
    `ALTER TABLE nodes ADD COLUMN config_remote TEXT;`,
    //6: what servers really used (most games state no minimum), kept per server and summed up per game
    `CREATE TABLE server_usage (
        server_uuid TEXT PRIMARY KEY,
        game_id INTEGER NOT NULL,
        peak_memory INTEGER NOT NULL DEFAULT 0,
        peak_disk INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
    );`,
    //7: nodes with no ports set: each new server gets free ones picked for it
    `ALTER TABLE nodes ADD COLUMN auto_ports INTEGER NOT NULL DEFAULT 0;`,
    //8: the recipe a server was made with (its tasks run after the game's install, also on a reinstall)
    `ALTER TABLE servers ADD COLUMN recipe TEXT;`,
];

export const openDb = (dataDir: string) => {
    fs.mkdirSync(dataDir, { recursive: true });
    db = new (loadSqlite().DatabaseSync)(path.join(dataDir, 'hosting.sqlite'));
    db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
    db.exec('CREATE TABLE IF NOT EXISTS migrations (version INTEGER PRIMARY KEY)');
    const current = (db.prepare('SELECT MAX(version) AS v FROM migrations').get() as any)?.v ?? 0;
    for (let i = current; i < migrations.length; i++) {
        db.exec('BEGIN');
        try {
            db.exec(migrations[i]);
            db.prepare('INSERT INTO migrations (version) VALUES (?)').run(i + 1);
            db.exec('COMMIT');
        } catch (error) {
            db.exec('ROLLBACK');
            throw error;
        }
    }
    return db;
};

export const getDb = () => db;

//Small helpers
export const one = <T = any>(sql: string, ...params: any[]) => db.prepare(sql).get(...params) as T | undefined;
export const all = <T = any>(sql: string, ...params: any[]) => db.prepare(sql).all(...params) as T[];
export const run = (sql: string, ...params: any[]) => db.prepare(sql).run(...params);
export const tx = <T>(fn: () => T): T => {
    db.exec('BEGIN IMMEDIATE');
    try {
        const out = fn();
        db.exec('COMMIT');
        return out;
    } catch (error) {
        db.exec('ROLLBACK');
        throw error;
    }
};

export const getSetting = (key: string, fallback = '') => one<{ value: string }>('SELECT value FROM settings WHERE key = ?', key)?.value ?? fallback;
export const setSetting = (key: string, value: string) => run(
    'INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value', key, value,
);
