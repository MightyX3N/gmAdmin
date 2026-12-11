import { appAddresses } from './appRecipes';
/**
 * Paid hosting through Paymenter (paymenter.org, MIT): gmAdmin installs it as a host server (Payments → Install
 * Paymenter), puts in gmAdmin's Paymenter extension (recipes/files/paymenter/extensions/Servers/GmAdmin), the Ko-fi
 * extension and gmAdmin's theme, and keeps its products in step with Pricing. Paymenter keeps the credits, makes
 * invoices and renews; it tells gmAdmin (POST /api/application/billing/event) when something is paid, renewed,
 * upgraded, suspended or ends, and gmAdmin changes the pool. gmAdmin asks Paymenter things through its extension
 * (POST <paymenter>/gmadmin/api, signed with a shared secret).
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import consoleFactory from '@lib/console';
import { txEnv } from '@core/globalData';
import { all, getSetting, one, run, setSetting, tx } from './db';
import { hostingConfig } from './config';
import { agentOf, agentRequest } from './agent';
import { logActivity } from './activity';
import { createApiKey } from './auth';
import { extraCa } from './recipes';
import { dropOidcClient, oidcClients, OIDC_PREFIX, saveOidcClient, siteEmailOf } from './oidc';
import type { UserRow } from './servers';
import type { NodeRow } from './wings';
import { UserError } from './servers';
const console = consoleFactory('Hosting:Paymenter');

const FILES = () => path.join(txEnv.txaPath, 'recipes', 'files', 'paymenter');

//MARK: Settings
export type PaymenterState = {
    on: boolean;
    /** the app (host server) it runs in */
    appId: string;
    /** where people reach it */
    url: string;
    /** where gmAdmin reaches it */
    internal: string;
    secret: string;
    currency: string;
    /** credits for 1 of the currency */
    rate: number;
    /** the application API key it uses (its id in api_keys) */
    keyId: string;
};
export const paymenterState = (): PaymenterState | null => {
    try {
        const s = JSON.parse(getSetting('paymenter', '') || 'null');
        return s && s.appId ? s : null;
    } catch {
        return null;
    }
};
/** Paymenter is set up and in use */
export const paymenterOn = () => !!paymenterState()?.on;
const saveState = (s: PaymenterState | null) => {
    setSetting('paymenter', s ? JSON.stringify(s) : '');
    //gmAdmin's own use of the host server (it can't be deleted while it's in use)
    setSetting('billing_app', s?.appId ?? '');
    setSetting('billing_on', s?.on ? '1' : '');
};
/** Credits for 1 of the money Paymenter uses */
export const creditRate = () => paymenterState()?.rate ?? 100;

/** What gmAdmin asks of Paymenter's gmAdmin extension */
export const pmCall = async <T = any>(action: string, body: Record<string, unknown> = {}, s = paymenterState()): Promise<T> => {
    if (!s) throw new UserError('Paymenter isn\'t set up (Host area → Payments).');
    const raw = JSON.stringify({ action, ...body });
    const sig = 'sha256=' + crypto.createHmac('sha256', s.secret).update(raw).digest('hex');
    const resp = await fetch(`${s.internal}/gmadmin/api`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'X-GmAdmin-Signature': sig }, body: raw,
        signal: AbortSignal.timeout(30_000),
    }).catch((e) => {
        throw new UserError(`Paymenter didn't answer: ${(e as Error).message}`);
    });
    const text = await resp.text();
    let out: any;
    try { out = JSON.parse(text); } catch { out = null; }
    if (!resp.ok) throw new UserError(out?.error ? `Paymenter: ${out.error}` : `Paymenter answered ${resp.status}.`);
    return out as T;
};
/** An account as Paymenter knows it */
export const pmUser = (u: UserRow) => ({ uuid: u.uuid, email: siteEmailOf(u).email, name: u.username, code: (u as any).code ?? null });

//MARK: Money
/** An account's credits (in Paymenter), as credits */
export const balanceOfAsync = async (u: UserRow) => {
    if (!paymenterOn()) return 0;
    const out = await pmCall<{ balance: number }>('summary', { user: pmUser(u) });
    const credits = Math.round(out.balance * creditRate());
    balCache.set(u.id, { at: Date.now(), credits });
    return credits;
};
/** An account's credits for the top bar: asked of Paymenter at most every 20 seconds (undefined: no billing site) */
const balCache = new Map<number, { at: number, credits: number }>();
export const topBarCredits = async (u: UserRow): Promise<number | undefined> => {
    if (!paymenterOn()) return undefined;
    const c = balCache.get(u.id);
    if (c && Date.now() - c.at < 20_000) return c.credits;
    try {
        const credits = await Promise.race([balanceOfAsync(u), new Promise<never>((_, rej) => setTimeout(() => rej(new Error('slow')), 4000))]);
        balCache.set(u.id, { at: Date.now(), credits });
        return credits;
    } catch {
        return c?.credits;
    }
};

/** The credits last read from Paymenter (for lists; undefined: not known yet, or no billing site) */
export const knownCredits = (userId: number) => paymenterOn() ? balCache.get(userId)?.credits : undefined;

/** Takes credits for something gmAdmin itself sells (a question to the assistant). Refused when there aren't enough */
export const chargeCredits = async (u: UserRow, credits: number, what: string) => {
    if (credits <= 0) return;
    if (!paymenterOn()) throw new UserError('Nothing can be paid for here.');
    await pmCall('charge', { user: pmUser(u), amount: credits / creditRate(), what });
};
/** Gives credits (copied from gmAdmin when Paymenter is set up, or back when something didn't happen) */
export const giveCredits = async (u: UserRow, credits: number, what: string) => {
    if (!credits) return;
    await pmCall('credit', { user: pmUser(u), amount: credits / creditRate(), what });
};

//MARK: Products
/** What Paymenter sells, from Pricing (in credits; Paymenter turns them into money with the rate) */
export const pricingForPaymenter = async () => {
    const { pricing, listTiers, sizeText, tierSize, listClasses } = await import('./pools');
    const { parsePrices } = await import('./billing');
    const s = paymenterState();
    const p = pricing();
    return {
        currency: s?.currency, rate: s?.rate, mode: p.mode,
        tiers: listTiers().map((t, i) => ({ id: t.id, name: t.name, first: i === 0, description: sizeText(tierSize(t)), prices: parsePrices(t) })),
        units: { period: p.period, free: p.free, max: p.max, prices: p.units },
        classes: listClasses().map((c) => ({ id: c.id, name: c.name, description: c.description, prices: parsePrices(c) })),
        test: { on: p.test.on, paid: p.test.paid },
    };
};
let syncTimer: NodeJS.Timeout | null = null;
/** Pricing changed: Paymenter's products follow (a moment later, once) */
export const syncSoon = () => {
    if (!paymenterOn()) return;
    if (syncTimer) clearTimeout(syncTimer);
    syncTimer = setTimeout(() => {
        syncTimer = null;
        syncProducts().catch((e) => console.warn(`Products: ${(e as Error).message}`));
    }, 1500);
};
export const syncProducts = async () => pmCall<{ products: number }>('sync', { pricing: await pricingForPaymenter() });

//MARK: Installing
type Step = { text: string, state: 'waiting' | 'doing' | 'done' | 'failed' };
let job: { steps: Step[], error: string | null, done: boolean, startedAt: number } | null = null;
export const installProgress = () => job;

const STEPS = [
    'Installed as a host server, with its database',
    'Its admin account and settings',
    'Connected to gmAdmin: a key for each side, made for you',
    'gmAdmin\'s extension, theme and "Sign in with gmAdmin" put in',
    'Pricing made into products',
    'What accounts have now copied over',
];

/** The files of a folder as a tar archive (for putting them into the app on its input) */
const tarOf = async (dir: string) => {
    const { execFile } = await import('node:child_process');
    return new Promise<Buffer>((resolve, reject) => {
        execFile('tar', ['-c', '-C', dir, '.'], { encoding: 'buffer', maxBuffer: 64 * 1024 * 1024 }, (err, out) => err ? reject(err) : resolve(out));
    });
};

/** A free port on the machine near the one asked for */
const freePort = async (node: NodeRow, near: number) => {
    for (let p = near; p < near + 200; p++) {
        const r = await agentRequest<any>(node, 'GET', `/api/ports/check?port=${p}`, undefined, 10_000).catch(() => null);
        if (r && !r.used && !r.owner) return p;
    }
    return near;
};

export type InstallInput = {
    nodeId?: number;
    /** a name on one of the host's domains, or the host's own domain: like the WordPress recipe's address */
    domainName?: { kind: 'host', domainId: number, label: string } | { kind: 'own', fqdn: string } | null;
    currency: string;
    rate: number;
    adminEmail: string;
    adminPassword: string;
    kofi: boolean;
    copy: boolean;
};

/** Installs Paymenter and connects it; the steps can be followed with installProgress() */
export const installPaymenter = async (me: UserRow, input: InstallInput) => {
    if (job && !job.done) throw new UserError('Paymenter is being installed already.');
    if (paymenterOn()) throw new UserError('Paymenter is set up already.');
    const currency = String(input.currency ?? '').toUpperCase();
    if (!/^[A-Z]{3}$/.test(currency)) throw new UserError('Pick a currency.');
    const rate = Number(input.rate);
    if (!(rate > 0) || rate > 1e6) throw new UserError('Credits for 1 must be more than 0.');
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(String(input.adminEmail ?? ''))) throw new UserError('Give the admin an email address.');
    if (String(input.adminPassword ?? '').length < 8) throw new UserError('Give the admin a password of at least 8 characters.');
    job = { steps: STEPS.map((text) => ({ text, state: 'waiting' })), error: null, done: false, startedAt: Date.now() };
    runInstall(me, { ...input, currency, rate }).catch((e) => {
        if (!job) return;
        const cur = job.steps.find((x) => x.state === 'doing');
        if (cur) cur.state = 'failed';
        job.error = (e as Error).message;
        job.done = true;
        console.error(`Installing Paymenter: ${(e as Error).message}`);
        logActivity({ userId: me.id, event: 'payments.paymenter', details: `Installing Paymenter didn't finish: ${(e as Error).message}` });
    });
    return job;
};

const step = (i: number) => {
    if (!job) return;
    job.steps.forEach((s, n) => {
        if (n < i && s.state !== 'done') s.state = 'done';
    });
    if (job.steps[i]) job.steps[i].state = 'doing';
};

const runInstall = async (me: UserRow, input: InstallInput) => {
    const { installApp } = await import('@routes/gmadmin/apps');
    const { nodeIpOf } = await import('./domains');
    step(0);
    //the app: Paymenter's own compose file, as a host server
    const nodes = all<NodeRow>('SELECT * FROM nodes ORDER BY local DESC, id');
    const node = (input.nodeId ? nodes.find((n) => n.id === Number(input.nodeId)) : nodes[0]);
    if (!node || !agentOf(node)) throw new Error('No machine with gmAdmin\'s agent for it (Host area → Nodes).');
    const port = await freePort(node, 8380);
    const secretOf = () => crypto.randomBytes(24).toString('base64url');
    const env = { DB_PASSWORD: secretOf(), DB_ROOT_PASSWORD: secretOf(), APP_PORT: String(port) };
    const net = input.domainName ? 'domain' : 'home';
    const added = await installApp({
        compose: fs.readFileSync(path.join(FILES(), 'compose.yaml'), 'utf8'), page: { kind: 'port', service: 'paymenter', port: 80 },
        name: 'Paymenter', env, files: {}, tell: [], net, domainName: input.domainName ?? undefined, nodeId: node.id,
        hostOwned: true, memory: 2048, disk: 10240, keep: false,
    }, { me, isHost: true, log: () => { } });
    const appUuid = added.id;
    const app = one<{ agent_id: string }>('SELECT agent_id FROM apps WHERE uuid = ?', appUuid)!;
    //the host server is gmAdmin's (Used by Payments) from now on
    saveState({ on: false, appId: appUuid, url: '', internal: '', secret: '', currency: input.currency, rate: input.rate, keyId: '' });
    await waitJob(node, added.job);
    //where people go and where gmAdmin reaches it: the same as every other app's site
    const { home: url, internal } = await appAddresses(node, app.agent_id, port);
    await waitHttp(internal);

    const exec = (cmd: string[], o: { service?: string, user?: string, stdin?: string, file?: Buffer, env?: Record<string, string>, run?: boolean, timeout?: number } = {}) =>
        agentRequest<{ code: number, out: string }>(node, 'POST', `/api/apps/${encodeURIComponent(app.agent_id)}/exec`, {
            service: o.service ?? 'paymenter', cmd, user: o.user ?? ((o.service ?? 'paymenter') === 'paymenter' ? 'nginx' : ''), stdin: o.stdin ?? '', stdinBase64: o.file ? o.file.toString('base64') : '',
            env: o.env ?? {}, run: !!o.run, timeout: o.timeout ?? 600,
        }, ((o.timeout ?? 600) + 60) * 1000);
    const must = async (what: string, p: Promise<{ code: number, out: string }>) => {
        const r = await p;
        if (r.code !== 0) throw new Error(`${what}: ${r.out.trim().slice(-500)}`);
        return r.out;
    };

    step(1);
    //gmAdmin's extension and the Ko-fi extension, and gmAdmin's theme (after the first start: Paymenter fills empty folders with its own)
    await must('Putting in the extensions', exec(['sh', '-c', 'tar -x -C /app/extensions && chown -R nginx:nginx /app/extensions'], { user: 'root', file: await tarOf(path.join(FILES(), 'extensions')) }));
    await must('Putting in the theme', exec(['sh', '-c', 'mkdir -p /app/themes/gmadmin && tar -x -C /app/themes/gmadmin && chown -R nginx:nginx /app/themes/gmadmin'], { user: 'root', file: await tarOf(path.join(FILES(), 'themes', 'gmadmin')) }));
    //the secrets of both sides, made here
    const secret = crypto.randomBytes(32).toString('base64url');
    const apiKey = createApiKey(me.id, 'application', 'Paymenter (Payments)');
    const keyId = apiKey.split('_')[1];
    const client = saveOidcClient({
        appId: appUuid, name: 'Billing',
        redirect_uris: [`${url}/gmadmin/sign-in/callback`],
        post_logout_redirect_uris: [`${url}/`],
    });
    const gmadminInternal = node.local ? `http://gmadmin.host:${hostingConfig.panelPort()}` : hostingConfig.publicUrl();
    const issuer = `${hostingConfig.publicUrl()}${OIDC_PREFIX}`;
    const setup = {
        company: getSetting('site_name', '') || 'Hosting',
        url, currency: input.currency,
        admin: { email: input.adminEmail, password: input.adminPassword, name: me.username },
        server: {
            gmadmin_url: gmadminInternal, panel_url: hostingConfig.publicUrl(), api_key: apiKey, secret,
            client_id: client.client_id, client_secret: client.client_secret, issuer, issuer_internal: `${gmadminInternal}${OIDC_PREFIX}`,
        },
        kofi: !!input.kofi,
    };
    const script = fs.readFileSync(path.join(FILES(), 'setup.php'), 'utf8').replace('__SETUP__', Buffer.from(JSON.stringify(setup)).toString('base64'));
    const out = await must('Setting it up', exec(['php'], { stdin: script, timeout: 300 }));
    if (!out.includes('gmadmin-setup-done')) throw new Error(`Setting it up: ${out.trim().slice(-500)}`);

    step(2);
    saveState({ on: false, appId: appUuid, url, internal, secret, currency: input.currency, rate: input.rate, keyId });
    await pmCall('status', {}, paymenterState()!);

    step(3);
    //gmAdmin's theme is built the way Paymenter builds themes (its asset builder, Node)
    const ca = extraCa();
    const caEnv: Record<string, string> = {};
    if (ca) {
        await must('The certificate authority for the theme build', exec(['sh', '-c', 'cat > /app/var/gmadmin-extra-ca.pem'], { user: 'root', stdin: ca }));
        Object.assign(caEnv, { NODE_EXTRA_CA_CERTS: '/app/var/gmadmin-extra-ca.pem', NPM_CONFIG_CAFILE: '/app/var/gmadmin-extra-ca.pem' });
    }
    await must('Building gmAdmin\'s theme', exec(['sh', '-c', 'npm install --no-audit --no-fund --loglevel=error && npm run build gmadmin'], { service: 'asset-builder', run: true, env: caEnv, timeout: 1500 }));
    await must('Turning on gmAdmin\'s theme', exec(['php', 'artisan', 'app:settings:change', 'theme', 'gmadmin']));
    await exec(['php', 'artisan', 'optimize:clear']);

    step(4);
    saveState({ on: true, appId: appUuid, url, internal, secret, currency: input.currency, rate: input.rate, keyId });
    await syncProducts();

    step(5);
    if (input.copy) await copyOver();
    if (job) {
        job.steps.forEach((s) => { s.state = 'done'; });
        job.done = true;
    }
    logActivity({ userId: me.id, event: 'payments.paymenter', details: `Paymenter installed at ${url} and connected.` });
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const waitJob = async (node: NodeRow, jobId: string) => {
    for (let i = 0; i < 900; i++) {
        const j = await agentRequest<any>(node, 'GET', `/api/jobs/${encodeURIComponent(jobId)}`, undefined, 10_000).catch(() => null);
        if (j?.error) throw new Error(`It didn't install: ${j.error}`);
        if (j?.done) return;
        await sleep(2000);
    }
    throw new Error('It took too long to install.');
};
const waitHttp = async (url: string) => {
    for (let i = 0; i < 180; i++) {
        const r = await fetch(`${url}/up`, { signal: AbortSignal.timeout(5000) }).catch(() => null);
        if (r && r.status < 500) return;
        await sleep(3000);
    }
    throw new Error('Paymenter didn\'t start.');
};

/** Credits and paid tiers and classes in gmAdmin move to Paymenter (once, when it is set up) */
const copyOver = async () => {
    const { balanceOf } = await import('./billing');
    for (const u of all<UserRow>('SELECT * FROM users WHERE is_admin = 0')) {
        try {
            const bal = balanceOf(u.id).total;
            if (bal > 0) {
                await giveCredits(u, bal, 'Credits from before');
                run('INSERT INTO credits (user_id, amount, kind, what, created_at) VALUES (?, ?, \'paid\', ?, ?)', u.id, -balanceOf(u.id).paid, 'Moved to the billing site', Date.now());
                if (balanceOf(u.id).given) run('INSERT INTO credits (user_id, amount, kind, what, created_at) VALUES (?, ?, \'given\', ?, ?)', u.id, -balanceOf(u.id).given, 'Moved to the billing site', Date.now());
            }
            //what they paid for keeps running until its end, then renews in Paymenter
            const sub = one<any>('SELECT * FROM subscriptions WHERE user_id = ? AND source = \'credits\' AND paid_until IS NOT NULL', u.id);
            if (sub) {
                const what = sub.memory !== null ? 'units' : `tier:${sub.plan_id}`;
                const r = await pmCall<{ service: number }>('adopt', { user: pmUser(u), what, period: sub.period, until: new Date(sub.paid_until).toISOString(), size: sub.memory !== null ? { memory: sub.memory, disk: sub.disk, cpu: sub.cpu, servers: sub.servers, ports: sub.ports } : null });
                run('UPDATE subscriptions SET period = \'external\', source = \'paymenter\', ref = ?, paid_until = NULL WHERE id = ?', String(r.service), sub.id);
            }
            for (const a of all<any>('SELECT * FROM class_access WHERE user_id = ? AND source = \'credits\' AND paid_until IS NOT NULL', u.id)) {
                const r = await pmCall<{ service: number }>('adopt', { user: pmUser(u), what: `class:${a.group_id}`, period: a.period, until: new Date(a.paid_until).toISOString() });
                run('UPDATE class_access SET period = \'external\', source = \'paymenter\', paid_until = NULL WHERE id = ?', a.id);
                void r;
            }
        } catch (error) {
            console.warn(`Copying ${u.username}: ${(error as Error).message}`);
        }
    }
};

/** Paymenter stops being used: nothing can be bought; what was paid runs until its period ends (Paymenter keeps its data) */
export const stopPaymenter = async (me: UserRow) => {
    const s = paymenterState();
    if (!s) throw new UserError('Paymenter isn\'t set up.');
    //what people have from Paymenter runs to the end of its period, then they go back to the first tier
    const summary = new Map<string, number>();
    for (const sub of all<any>('SELECT s.*, u.uuid FROM subscriptions s JOIN users u ON u.id = s.user_id WHERE s.source = \'paymenter\'')) {
        const until = summary.get(sub.ref) ?? Date.now() + 30 * 86_400_000;
        run('UPDATE subscriptions SET paid_until = ? WHERE id = ?', until, sub.id);
    }
    for (const a of all<any>('SELECT * FROM class_access WHERE source = \'paymenter\'')) run('UPDATE class_access SET paid_until = ? WHERE id = ?', Date.now() + 30 * 86_400_000, a.id);
    if (oidcClients().some((c) => c.appId === s.appId)) dropOidcClient(s.appId);
    run('DELETE FROM api_keys WHERE identifier = ?', s.keyId);
    saveState({ ...s, on: false });
    setSetting('paymenter', '');
    setSetting('billing_app', '');
    setSetting('billing_on', '');
    logActivity({ userId: me.id, event: 'payments.paymenter', details: 'Stopped using Paymenter.' });
};

//MARK: From Paymenter
type PmEvent = {
    event: 'create' | 'suspend' | 'unsuspend' | 'terminate' | 'upgrade' | 'test';
    service?: { id: number, what: string | null, status: string, price: number, currency: string, period: { unit: string, count: number, type: string } | null, expires_at: string | null, properties: Record<string, string>, ref: string | null };
    user?: { id: number, email: string, uuid: string | null };
};
const userOfEvent = (e: PmEvent) => {
    const u = e.user?.uuid ? one<UserRow>('SELECT * FROM users WHERE uuid = ?', e.user.uuid) : undefined;
    if (u) return u;
    const fake = /^(.+)@users\.gmadmin\.invalid$/i.exec(e.user?.email ?? '');
    return fake ? one<UserRow>('SELECT * FROM users WHERE username = ? COLLATE NOCASE', fake[1]) : one<UserRow>('SELECT * FROM users WHERE email = ? COLLATE NOCASE', e.user?.email ?? '');
};

/**
 * POST /api/application/billing/event (Paymenter's gmAdmin extension, with gmAdmin's application API key):
 * something bought there was paid (create), changed (upgrade), stopped for not being paid (suspend), paid again
 * (unsuspend) or ended (terminate). gmAdmin changes the pool.
 */
export const billingEvent = async (e: PmEvent) => {
    if (e.event === 'test') return { ok: true };
    const sv = e.service;
    if (!sv?.what) throw new UserError('No product: save Pricing in gmAdmin again.');
    const user = userOfEvent(e);
    if (!user) throw new UserError('No such gmAdmin account.');
    const ref = String(sv.id);
    const pools = await import('./pools');
    const { stopAll } = pools as any;
    const [kind, idText] = sv.what.split(':');
    const id = Number(idText);
    const done = (details: string) => {
        logActivity({ userId: user.id, event: 'payments.paymenter', details });
        return { ok: true };
    };
    if (kind === 'tier' || kind === 'units') {
        if (e.event === 'create' || e.event === 'upgrade') {
            if (kind === 'tier') await pools.tierFromBilling(user, id, ref);
            else await pools.unitsFromBilling(user, sizeFrom(sv.properties), ref);
            return done(`${kind === 'tier' ? pools.getTier(id)?.name ?? 'A tier' : 'A bigger pool'} (paid on the billing site)`);
        }
        const sub = one<any>('SELECT * FROM subscriptions WHERE user_id = ? AND source = \'paymenter\' AND ref = ?', user.id, ref);
        if (!sub) return { ok: true, note: 'Not their pool any more.' };
        if (e.event === 'suspend') {
            run('UPDATE subscriptions SET status = \'unpaid\', unpaid_since = ? WHERE id = ?', Date.now(), sub.id);
            await stopAll?.(user.id, 'Your pool wasn\'t paid');
            return done('Your pool wasn\'t paid: its servers stopped.');
        }
        if (e.event === 'unsuspend') {
            run('UPDATE subscriptions SET status = \'active\', unpaid_since = NULL WHERE id = ?', sub.id);
            return done('Your pool is paid again.');
        }
        if (e.event === 'terminate') {
            await pools.endBillingSub(sub, 'Your pool ended (billing site)');
            return done('Your pool ended: back to the first tier.');
        }
    }
    if (kind === 'class') {
        const a = one<any>('SELECT * FROM class_access WHERE user_id = ? AND group_id = ?', user.id, id);
        if (e.event === 'create' || e.event === 'unsuspend' || e.event === 'upgrade') {
            run('DELETE FROM class_access WHERE user_id = ? AND group_id = ?', user.id, id);
            run('INSERT INTO class_access (user_id, group_id, period, price, source, created_at) VALUES (?, ?, \'external\', 0, \'paymenter\', ?)', user.id, id, Date.now());
            return done(`${pools.getClass(id)?.name ?? 'A'} nodes (paid on the billing site)`);
        }
        if (a && (e.event === 'suspend' || e.event === 'terminate')) {
            run('DELETE FROM class_access WHERE id = ?', a.id);
            await stopAll?.(user.id, `${pools.getClass(id)?.name ?? 'Those'} nodes weren't paid`, pools.classNodes(id).map((n) => n.id));
            return done(`${pools.getClass(id)?.name ?? 'Those'} nodes ended.`);
        }
        return { ok: true };
    }
    if (kind === 'test' || kind === 'pool') {
        const xp = await import('./extraPools');
        const [refKind, refId] = String(sv.ref ?? '').split(':');
        if (e.event === 'create' || e.event === 'unsuspend') {
            if (refKind === 'test') await xp.testPaid(Number(refId), ref);
            else if (refKind === 'pool') xp.poolPaid(Number(refId), ref);
            return done(kind === 'test' ? 'Your test pool is paid.' : 'Your pool is paid.');
        }
        const pool = one<any>('SELECT * FROM pools WHERE external_id = ?', `paymenter:${ref}`) ?? (refKind === 'pool' ? xp.getExtraPool(Number(refId)) : undefined);
        if (!pool) return { ok: true };
        if (e.event === 'suspend') {
            await xp.stopPoolItems(pool, 'The pool wasn\'t paid');
            return done(`${pool.label} wasn't paid: its servers stopped.`);
        }
        if (e.event === 'terminate') {
            await xp.endPool(pool, 'It ended on the billing site');
            return done(`${pool.label} ended.`);
        }
        return { ok: true };
    }
    throw new UserError(`Unknown product ${sv.what}.`);
};
const sizeFrom = (props: Record<string, string>) => ({
    memory: Number(props.memory ?? NaN), disk: Number(props.disk ?? NaN), cpu: Number(props.cpu ?? NaN), servers: Number(props.servers ?? NaN), ports: Number(props.ports ?? NaN),
});

/** POST /api/application/billing/find (the Ko-fi extension): the account a payment is from */
export const findForPayment = async (b: any) => {
    const { findAccountFor } = await import('./payments');
    const order: string[] = Array.isArray(b?.order) ? b.order.map(String) : ['email', 'discord', 'code'];
    for (const by of order) {
        const u = by === 'email' && b?.email ? findAccountFor({ email: String(b.email) })
            : by === 'discord' && b?.discordId ? findAccountFor({ discordId: String(b.discordId) })
                : by === 'code' && b?.text ? findAccountFor({ text: String(b.text) }) : undefined;
        if (u) return { uuid: u.uuid, email: siteEmailOf(u).email, name: u.username };
    }
    return { uuid: null };
};

//MARK: For the panel
/** An account's billing: its credits and what it has, with the billing site's links */
export const billingOf = async (u: UserRow) => {
    const s = paymenterState();
    if (!s?.on) return null;
    try {
        const out = await pmCall<any>('summary', { user: pmUser(u) });
        //the top bar shows the same number
        balCache.set(u.id, { at: Date.now(), credits: Math.round(out.balance * s.rate) });
        const link = (p: string) => `${s.url}${p}`;
        return {
            credits: Math.round(out.balance * s.rate), money: out.balance, currency: out.currency, url: s.url,
            services: out.services, open: out.open,
            buy: Object.fromEntries(Object.entries(out.buy as Record<string, string>).map(([k]) => [k, link(`/gmadmin/buy?what=${encodeURIComponent(k)}`)])),
            links: out.links,
        };
    } catch (error) {
        return { error: (error as Error).message, url: s.url };
    }
};

/** For the host's Payments page */
export const paymenterPublic = async () => {
    const s = paymenterState();
    const base = { installing: job && !job.done ? job : null, lastInstall: job };
    if (!s) return { state: 'none', ...base };
    if (!s.on) return { state: 'installing', appId: s.appId, ...base };
    let status: any = null;
    try {
        status = await pmCall('status');
    } catch (error) {
        status = { error: (error as Error).message };
    }
    const pricing = await pricingForPaymenter();
    return { state: 'on', appId: s.appId, url: s.url, currency: s.currency, rate: s.rate, status, pricing, ...base };
};

/** For tests: the ref of an account's pool service */
export const _paymenterInternals = { saveState, copyOver };
void tx;
