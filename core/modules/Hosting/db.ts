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
    //9: where players, allowlist and bans come from: per game (the host), and a server's own choice
    `ALTER TABLE games ADD COLUMN player_sources TEXT;
     ALTER TABLE servers ADD COLUMN player_sources TEXT;`,
    //10: plugins/mods every server of a game gets (the host's list, with the versions each works with)
    `ALTER TABLE games ADD COLUMN mandatory TEXT;`,
    //11: recipes the host added (written in the panel, uploaded, or from a link)
    `CREATE TABLE recipes (
        id TEXT PRIMARY KEY,
        yaml TEXT NOT NULL,
        url TEXT,
        created_at INTEGER NOT NULL
    );`,
    //12: the host's public website pages
    `CREATE TABLE pages (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        path TEXT NOT NULL UNIQUE,
        mode TEXT NOT NULL DEFAULT 'simple',
        blocks TEXT NOT NULL DEFAULT '[]',
        html TEXT NOT NULL DEFAULT '',
        bbcode TEXT NOT NULL DEFAULT '',
        in_menu INTEGER NOT NULL DEFAULT 1,
        sort INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
    );`,
    //13: node groups (a plan picks a group), what each machine keeps free for itself, whole nodes, joining with one command
    `CREATE TABLE node_groups (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL
    );
    INSERT INTO node_groups (name, created_at) VALUES ('Standard', CAST(strftime('%s','now') AS INTEGER) * 1000);
    ALTER TABLE nodes ADD COLUMN group_id INTEGER REFERENCES node_groups(id);
    UPDATE nodes SET group_id = (SELECT id FROM node_groups WHERE name = 'Standard');
    ALTER TABLE nodes ADD COLUMN auto_size INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE nodes ADD COLUMN headroom_off INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE nodes ADD COLUMN whole_allowed INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE nodes ADD COLUMN whole_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
    ALTER TABLE nodes ADD COLUMN whole_since INTEGER;
    ALTER TABLE nodes ADD COLUMN measured TEXT;
    CREATE TABLE node_joins (
        code TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        group_id INTEGER,
        created_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        node_id INTEGER REFERENCES nodes(id) ON DELETE SET NULL
    );`,
    //14: plans, credits, what accounts pay for (subscriptions), free servers, sharing with others
    `CREATE TABLE plans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'both',
        group_id INTEGER REFERENCES node_groups(id) ON DELETE SET NULL,
        whole INTEGER NOT NULL DEFAULT 0,
        memory INTEGER,
        disk INTEGER,
        cpu INTEGER,
        servers INTEGER,
        games TEXT,
        prices TEXT NOT NULL DEFAULT '{}',
        billed TEXT NOT NULL DEFAULT 'exists',
        on_empty TEXT NOT NULL DEFAULT 'default',
        locked INTEGER NOT NULL DEFAULT 0,
        shareable INTEGER NOT NULL DEFAULT 1,
        public INTEGER NOT NULL DEFAULT 1,
        self_pick INTEGER NOT NULL DEFAULT 1,
        free INTEGER NOT NULL DEFAULT 0,
        sort INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        plan_id INTEGER NOT NULL REFERENCES plans(id),
        period TEXT NOT NULL,
        price INTEGER NOT NULL DEFAULT 0,
        paid_until INTEGER,
        paid_left INTEGER NOT NULL DEFAULT 0,
        last_paid INTEGER NOT NULL DEFAULT 0,
        last_given INTEGER NOT NULL DEFAULT 0,
        status TEXT NOT NULL DEFAULT 'active',
        unpaid_since INTEGER,
        source TEXT NOT NULL DEFAULT 'credits',
        ref TEXT,
        node_id INTEGER REFERENCES nodes(id) ON DELETE SET NULL,
        ticked_at INTEGER,
        created_at INTEGER NOT NULL
    );
    ALTER TABLE servers ADD COLUMN subscription_id INTEGER REFERENCES subscriptions(id) ON DELETE SET NULL;
    CREATE TABLE credits (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        amount INTEGER NOT NULL,
        kind TEXT NOT NULL,
        what TEXT NOT NULL,
        ref TEXT UNIQUE,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE credit_schedules (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        target TEXT NOT NULL,
        amount INTEGER NOT NULL,
        every TEXT NOT NULL,
        next_at INTEGER,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE payments_unmatched (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        source TEXT NOT NULL,
        from_name TEXT NOT NULL DEFAULT '',
        contact TEXT NOT NULL DEFAULT '',
        paid TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL DEFAULT '',
        gives TEXT NOT NULL DEFAULT '{}',
        ref TEXT UNIQUE,
        status TEXT NOT NULL DEFAULT 'open',
        created_at INTEGER NOT NULL
    );
    CREATE TABLE free_time (
        user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
        period_key TEXT NOT NULL,
        used INTEGER NOT NULL DEFAULT 0,
        carried INTEGER NOT NULL DEFAULT 0
    );
    CREATE TABLE shares (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        owner_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        perms TEXT NOT NULL DEFAULT '[]',
        servers TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'pending',
        created_at INTEGER NOT NULL,
        UNIQUE (owner_id, user_id)
    );
    ALTER TABLE users ADD COLUMN code TEXT;
    ALTER TABLE users ADD COLUMN email_checked INTEGER NOT NULL DEFAULT 0;`,
    //15: apps (Docker Compose apps run by the agent on a node), who can use them, and the host's app list
    `ALTER TABLE nodes ADD COLUMN agent_url TEXT;
    ALTER TABLE nodes ADD COLUMN agent_token TEXT;
    CREATE TABLE apps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uuid TEXT NOT NULL UNIQUE,
        name TEXT NOT NULL,
        owner_id INTEGER NOT NULL REFERENCES users(id),
        node_id INTEGER NOT NULL REFERENCES nodes(id),
        agent_id TEXT NOT NULL,
        store_id TEXT NOT NULL DEFAULT '',
        -- what it is: the store app's name ("Jellyfin"), or "Your own compose file"
        kind_name TEXT NOT NULL DEFAULT '',
        subscription_id INTEGER REFERENCES subscriptions(id) ON DELETE SET NULL,
        memory INTEGER NOT NULL DEFAULT 0,
        disk INTEGER NOT NULL DEFAULT 0,
        cpu INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL,
        UNIQUE (node_id, agent_id)
    );
    CREATE TABLE app_admins (
        app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        username TEXT NOT NULL COLLATE NOCASE,
        perms TEXT NOT NULL DEFAULT '[]',
        PRIMARY KEY (app_id, username)
    );
    CREATE TABLE app_store (
        store_id TEXT PRIMARY KEY,
        for_accounts INTEGER NOT NULL DEFAULT 0
    );`,
    //16: the assistant: what each plan gives of it, and every question asked (for the free count, credits and the host's numbers)
    `ALTER TABLE plans ADD COLUMN assistant TEXT;
    CREATE TABLE assistant_use (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        server_id TEXT,
        credits INTEGER NOT NULL DEFAULT 0,
        tokens_in INTEGER NOT NULL DEFAULT 0,
        tokens_out INTEGER NOT NULL DEFAULT 0,
        usd REAL,
        changes INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
    );
    CREATE INDEX assistant_use_user ON assistant_use (user_id, created_at);`,
    //17: what admins did on each server (the server's History page)
    `CREATE TABLE server_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        server_id TEXT NOT NULL,
        ts INTEGER NOT NULL,
        by TEXT NOT NULL,
        kind TEXT NOT NULL,
        text TEXT NOT NULL,
        assistant INTEGER NOT NULL DEFAULT 0
    );
    CREATE INDEX server_history_server ON server_history (server_id, id);`,
    //18: the host's own apps (pasted compose files kept in the Library)
    `CREATE TABLE own_apps (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        compose TEXT NOT NULL,
        page TEXT NOT NULL DEFAULT '{}',
        for_accounts INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
    );`,
    //19: admins inside games gmAdmin runs itself (Garry's Mod), per server, by Steam ID
    `CREATE TABLE ingame_admins (
        server_id TEXT NOT NULL,
        steam TEXT NOT NULL,
        name TEXT NOT NULL,
        level TEXT NOT NULL,
        added_by TEXT,
        added_at INTEGER NOT NULL,
        PRIMARY KEY (server_id, steam)
    );`,
    //20: how servers and apps are reached: the ways each machine offers, a game server's way, and domains
    `ALTER TABLE nodes ADD COLUMN ways TEXT;
    ALTER TABLE servers ADD COLUMN net TEXT NOT NULL DEFAULT 'local';
    CREATE TABLE domains (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        domain TEXT NOT NULL UNIQUE,
        prefix TEXT NOT NULL DEFAULT '',
        who TEXT NOT NULL DEFAULT 'everyone',
        plan_ids TEXT NOT NULL DEFAULT '[]',
        provider TEXT NOT NULL DEFAULT 'cloudflare',
        token TEXT NOT NULL,
        zone_id TEXT NOT NULL,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE domain_names (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        fqdn TEXT NOT NULL UNIQUE,
        domain_id INTEGER REFERENCES domains(id) ON DELETE CASCADE,
        target TEXT NOT NULL,
        record_ids TEXT NOT NULL DEFAULT '[]',
        created_at INTEGER NOT NULL
    );`,
    //21: the host's shared folders (given to apps and game servers by recipes), and the folders each one got
    `CREATE TABLE shared_folders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        root TEXT NOT NULL,
        path TEXT NOT NULL DEFAULT '',
        mode TEXT NOT NULL DEFAULT 'ro',
        created_at INTEGER NOT NULL
    );
    ALTER TABLE servers ADD COLUMN folders TEXT NOT NULL DEFAULT '[]';
    ALTER TABLE apps ADD COLUMN folders TEXT NOT NULL DEFAULT '[]';`,
    //22: one pool per account (plans become the tiers of an upgrade path, or a size bought per unit), node classes
    //(node groups an account buys access to), and moving servers between nodes. Plans and what accounts paid
    //for are removed: accounts start on the first tier, their servers stay.
    `ALTER TABLE users ADD COLUMN limit_servers INTEGER;
    ALTER TABLE users ADD COLUMN pool_kind TEXT;
    ALTER TABLE plans ADD COLUMN ports INTEGER;
    ALTER TABLE plans ADD COLUMN time_minutes INTEGER;
    ALTER TABLE plans ADD COLUMN time_per TEXT;
    ALTER TABLE subscriptions ADD COLUMN memory INTEGER;
    ALTER TABLE subscriptions ADD COLUMN disk INTEGER;
    ALTER TABLE subscriptions ADD COLUMN cpu INTEGER;
    ALTER TABLE subscriptions ADD COLUMN servers INTEGER;
    ALTER TABLE subscriptions ADD COLUMN ports INTEGER;
    ALTER TABLE node_groups ADD COLUMN prices TEXT NOT NULL DEFAULT '{}';
    ALTER TABLE node_groups ADD COLUMN description TEXT NOT NULL DEFAULT '';
    ALTER TABLE node_groups ADD COLUMN sort INTEGER NOT NULL DEFAULT 0;
    UPDATE node_groups SET sort = id;
    CREATE TABLE class_access (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        group_id INTEGER NOT NULL REFERENCES node_groups(id) ON DELETE CASCADE,
        period TEXT NOT NULL,
        price INTEGER NOT NULL DEFAULT 0,
        paid_until INTEGER,
        last_paid INTEGER NOT NULL DEFAULT 0,
        last_given INTEGER NOT NULL DEFAULT 0,
        source TEXT NOT NULL DEFAULT 'credits',
        created_at INTEGER NOT NULL,
        UNIQUE (user_id, group_id)
    );
    ALTER TABLE servers ADD COLUMN move_to INTEGER REFERENCES nodes(id) ON DELETE SET NULL;
    ALTER TABLE servers ADD COLUMN move_state TEXT;
    ALTER TABLE apps ADD COLUMN move_state TEXT;
    UPDATE servers SET subscription_id = NULL;
    UPDATE apps SET subscription_id = NULL;
    UPDATE nodes SET whole_user_id = NULL, whole_since = NULL;
    DELETE FROM subscriptions;
    DELETE FROM credit_schedules WHERE target LIKE 'plan:%';
    DELETE FROM plans;`,
    //23: extra pools next to an account's main pool (a test pool it asked for, one the host gave, one transferred to it),
    //asking for a test pool, transfers of servers, apps and pools between accounts, and the host's own servers and apps.
    //A server moved from the main pool into a test pool keeps its place (and size) in the main pool: main_*.
    `CREATE TABLE pools (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        label TEXT NOT NULL,
        memory INTEGER,
        disk INTEGER,
        cpu INTEGER,
        servers INTEGER,
        ports INTEGER,
        group_id INTEGER REFERENCES node_groups(id) ON DELETE SET NULL,
        ends_at INTEGER,
        price INTEGER NOT NULL DEFAULT 0,
        period TEXT,
        paid_until INTEGER,
        external_id TEXT UNIQUE,
        warned TEXT NOT NULL DEFAULT '',
        created_at INTEGER NOT NULL
    );
    CREATE TABLE test_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        memory INTEGER NOT NULL,
        disk INTEGER NOT NULL,
        cpu INTEGER NOT NULL DEFAULT 0,
        servers INTEGER NOT NULL,
        days INTEGER NOT NULL,
        status TEXT NOT NULL DEFAULT 'waiting',
        pool_id INTEGER REFERENCES pools(id) ON DELETE SET NULL,
        asked_at INTEGER NOT NULL,
        decided_at INTEGER
    );
    CREATE TABLE transfers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL,
        item_id INTEGER NOT NULL,
        from_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        to_user INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        upgrade TEXT,
        tier_id INTEGER,
        paid INTEGER NOT NULL DEFAULT 0,
        period TEXT,
        status TEXT NOT NULL DEFAULT 'waiting',
        created_at INTEGER NOT NULL,
        decided_at INTEGER
    );
    ALTER TABLE servers ADD COLUMN pool_id INTEGER REFERENCES pools(id) ON DELETE SET NULL;
    ALTER TABLE servers ADD COLUMN main_memory INTEGER;
    ALTER TABLE servers ADD COLUMN main_disk INTEGER;
    ALTER TABLE servers ADD COLUMN main_cpu INTEGER;
    ALTER TABLE servers ADD COLUMN host_owned INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE apps ADD COLUMN pool_id INTEGER REFERENCES pools(id) ON DELETE SET NULL;
    ALTER TABLE apps ADD COLUMN main_memory INTEGER;
    ALTER TABLE apps ADD COLUMN main_disk INTEGER;
    ALTER TABLE apps ADD COLUMN main_cpu INTEGER;
    ALTER TABLE apps ADD COLUMN host_owned INTEGER NOT NULL DEFAULT 0;
    CREATE TABLE app_usage (
        store_id TEXT PRIMARY KEY,
        peak_memory INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL
    );`,
    //24: roles (Owner, Admin, User and the host's own): what people may do, several per account, and the matching
    //roles in Discord and WordPress
    `CREATE TABLE roles (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE COLLATE NOCASE,
        color TEXT NOT NULL DEFAULT 'grey',
        perms TEXT NOT NULL DEFAULT '[]',
        system TEXT,
        for_new INTEGER NOT NULL DEFAULT 0,
        discord_role TEXT NOT NULL DEFAULT '',
        wp_roles TEXT NOT NULL DEFAULT '[]',
        sort INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE user_roles (
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role_id INTEGER NOT NULL REFERENCES roles(id) ON DELETE CASCADE,
        source TEXT NOT NULL DEFAULT 'host',
        created_at INTEGER NOT NULL,
        PRIMARY KEY (user_id, role_id)
    );`,
    //25: one pool per node (its servers and apps share its size, its ports and its SQL server), and the shop in
    //gmAdmin: products (pool plans) with a price per location and options, plans that renew, orders, coupons.
    //Existing accounts' servers are put into pools per node by migrateToNodePools() when gmAdmin starts.
    `ALTER TABLE pools ADD COLUMN node_id INTEGER REFERENCES nodes(id) ON DELETE SET NULL;
    ALTER TABLE pools ADD COLUMN product_id INTEGER;
    ALTER TABLE pools ADD COLUMN own_ip TEXT;
    ALTER TABLE pools ADD COLUMN sql INTEGER NOT NULL DEFAULT 1;
    ALTER TABLE pools ADD COLUMN runs TEXT;
    ALTER TABLE pools ADD COLUMN questions INTEGER;
    ALTER TABLE pools ADD COLUMN status TEXT NOT NULL DEFAULT 'active';
    ALTER TABLE allocations ADD COLUMN pool_id INTEGER REFERENCES pools(id) ON DELETE SET NULL;
    ALTER TABLE allocations ADD COLUMN app_id INTEGER REFERENCES apps(id) ON DELETE SET NULL;
    ALTER TABLE allocations ADD COLUMN notes TEXT NOT NULL DEFAULT '';
    ALTER TABLE games ADD COLUMN fixed_ports TEXT;
    ALTER TABLE servers ADD COLUMN port_taken TEXT;
    ALTER TABLE servers ADD COLUMN recipe_group TEXT;
    ALTER TABLE apps ADD COLUMN recipe_group TEXT;
    ALTER TABLE games ADD COLUMN icon TEXT;
    ALTER TABLE servers ADD COLUMN icon TEXT;
    ALTER TABLE apps ADD COLUMN icon TEXT;
    CREATE TABLE node_ips (
        node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        ip TEXT NOT NULL,
        alias TEXT NOT NULL DEFAULT '',
        whole INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (node_id, ip)
    );
    CREATE TABLE products (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,
        kind TEXT NOT NULL DEFAULT 'pool',
        memory INTEGER,
        disk INTEGER,
        cpu INTEGER,
        servers INTEGER,
        ports INTEGER,
        sql INTEGER NOT NULL DEFAULT 1,
        questions INTEGER,
        runs TEXT,
        recipe TEXT,
        period TEXT NOT NULL DEFAULT 'month',
        yearly_off INTEGER NOT NULL DEFAULT 0,
        trial_days INTEGER NOT NULL DEFAULT 0,
        public INTEGER NOT NULL DEFAULT 1,
        sort INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE product_locations (
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        node_id INTEGER NOT NULL REFERENCES nodes(id) ON DELETE CASCADE,
        price INTEGER,
        credits INTEGER,
        moving TEXT NOT NULL DEFAULT 'plan',
        sold INTEGER NOT NULL DEFAULT 1,
        PRIMARY KEY (product_id, node_id)
    );
    CREATE TABLE product_options (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        product_id INTEGER NOT NULL REFERENCES products(id) ON DELETE CASCADE,
        kind TEXT NOT NULL,
        amount INTEGER NOT NULL DEFAULT 1,
        price INTEGER,
        credits INTEGER,
        most INTEGER NOT NULL DEFAULT 1,
        sold INTEGER NOT NULL DEFAULT 1
    );
    CREATE TABLE shop_subs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        pool_id INTEGER REFERENCES pools(id) ON DELETE SET NULL,
        product_id INTEGER REFERENCES products(id) ON DELETE SET NULL,
        node_id INTEGER REFERENCES nodes(id) ON DELETE SET NULL,
        options TEXT NOT NULL DEFAULT '{}',
        price INTEGER,
        credits INTEGER,
        pay TEXT NOT NULL,
        ref TEXT,
        period TEXT NOT NULL DEFAULT 'month',
        status TEXT NOT NULL DEFAULT 'active',
        coupon TEXT,
        coupon_left INTEGER,
        paid_until INTEGER,
        failed_at INTEGER,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE orders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        sub_id INTEGER REFERENCES shop_subs(id) ON DELETE SET NULL,
        what TEXT NOT NULL,
        amount INTEGER NOT NULL DEFAULT 0,
        credits INTEGER NOT NULL DEFAULT 0,
        pay TEXT NOT NULL,
        ref TEXT,
        status TEXT NOT NULL DEFAULT 'waiting',
        data TEXT NOT NULL DEFAULT '{}',
        created_at INTEGER NOT NULL
    );
    CREATE TABLE coupons (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT NOT NULL UNIQUE COLLATE NOCASE,
        percent INTEGER,
        amount INTEGER,
        lasts TEXT NOT NULL DEFAULT 'once',
        most INTEGER,
        used INTEGER NOT NULL DEFAULT 0,
        ends_at INTEGER,
        product_id INTEGER REFERENCES products(id) ON DELETE CASCADE,
        active INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL
    );
    CREATE TABLE pool_databases (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        pool_id INTEGER NOT NULL REFERENCES pools(id) ON DELETE CASCADE,
        item_kind TEXT NOT NULL,
        item_id INTEGER NOT NULL,
        name TEXT NOT NULL,
        user TEXT NOT NULL,
        password TEXT NOT NULL,
        created_at INTEGER NOT NULL,
        UNIQUE (pool_id, name)
    );`,
    //26: apps like games: their history, who uses them (players), an allow list and bans
    `CREATE TABLE app_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        at INTEGER NOT NULL,
        who TEXT NOT NULL,
        kind TEXT NOT NULL,
        what TEXT NOT NULL
    );
    CREATE INDEX app_history_app ON app_history (app_id, at);
    CREATE TABLE app_players (
        app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        PRIMARY KEY (app_id, user_id)
    );
    CREATE TABLE app_allow (
        app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        by TEXT NOT NULL,
        at INTEGER NOT NULL,
        PRIMARY KEY (app_id, user_id)
    );
    CREATE TABLE app_bans (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        app_id INTEGER NOT NULL REFERENCES apps(id) ON DELETE CASCADE,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        reason TEXT NOT NULL DEFAULT '',
        until INTEGER,
        by TEXT NOT NULL,
        at INTEGER NOT NULL,
        revoked INTEGER NOT NULL DEFAULT 0
    );`,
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

/** The host's Steam Web API key (Host area > Settings), for every server that has none of its own */
export const hostSteamApiKey = () => {
    try {
        return getSetting('steam_api_key');
    } catch {
        return '';
    }
};
