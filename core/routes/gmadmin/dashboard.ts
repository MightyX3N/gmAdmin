const modulename = 'WebServer:ServerDashboard';
import consoleFactory from '@lib/console';
import pidusage from 'pidusage';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { serverContext } from '@lib/serverContext';
import { hostedOf } from '@modules/Hosting/hostedServers';
import { hostedUsage } from '@modules/Hosting/runner';
import { serverPublic } from '@modules/Hosting/servers';
import { readList, serverSources } from '@modules/Hosting/playerSources';
const console = consoleFactory(modulename);

/** When each player of a list-based source was first seen online (per server), for "time online" */
const firstSeen = new Map<string, Map<string, number>>();

/**
 * GET /gmadmin/dashboard: the current server's numbers, what it is, and who is online
 */
export const dashboardGet = async (ctx: AuthedCtx) => {
    const srvId = serverContext.current()?.id ?? 'main';
    const adapter = txCore.gameAdapters.current;
    const settings = txCore.gameAdapters.currentSettings;
    const child = txCore.fxRunner.child;
    const running = !!child?.isAlive;
    const hosted = serverContext.current()?.runner === 'wings' ? hostedOf(srvId) : undefined;
    const pub = hosted ? serverPublic(hosted.id) : null;

    //CPU, RAM, uptime: from Wings on a node, from the process here
    let cpu: number | null = null, memoryBytes: number | null = null, memoryLimitBytes: number | null = null, uptimeMs = 0;
    if (hosted) {
        const u = await hostedUsage().catch(() => undefined);
        if (u) {
            cpu = u.cpu; memoryBytes = u.memoryBytes; memoryLimitBytes = u.memoryLimitBytes;
            uptimeMs = u.state === 'offline' ? 0 : u.uptimeMs;
        }
    } else if (running && child?.pid) {
        const u = await pidusage(child.pid).catch(() => undefined);
        if (u) { cpu = u.cpu; memoryBytes = u.memory; }
        uptimeMs = child.uptime;
    }

    //who is online
    let online: { name: string, sinceMs: number }[] = [];
    let listMax: number | undefined;
    const { sources, builtin } = serverSources();
    if (running) {
        if (builtin || sources.players?.type === 'builtin') {
            online = txCore.fxPlayerlist.getPlayerList().map((p) => {
                const pl = txCore.fxPlayerlist.getPlayerById(p.netid) as any;
                return { name: p.displayName, sinceMs: pl?.tsConnected ? Date.now() - pl.tsConnected * 1000 : 0 };
            });
        } else if (sources.players) {
            const list = await readList('players').catch(() => ({ entries: [] as { name: string }[], max: undefined }));
            listMax = list.max;
            const seen = firstSeen.get(srvId) ?? new Map<string, number>();
            const now = Date.now();
            const names = new Set(list.entries.map((e) => e.name));
            for (const n of [...seen.keys()]) if (!names.has(n)) seen.delete(n);
            for (const n of names) if (!seen.has(n)) seen.set(n, now);
            firstSeen.set(srvId, seen);
            online = [...names].map((n) => ({ name: n, sinceMs: now - seen.get(n)! }));
        }
    } else {
        firstSeen.delete(srvId);
    }

    //what it is: the game decides (Garry's Mod: map and gamemode), else the egg's variables
    let live;
    if (running && child?.netEndpoint && adapter.getServerInfo) {
        live = await adapter.getServerInfo(child.netEndpoint).catch(() => undefined);
    }
    const info: { label: string, value: string }[] = [];
    info.push({ label: 'Game', value: pub?.game?.name ?? adapter.name });
    if (pub?.address) info.push({ label: 'Address', value: pub.address });
    if (adapter.dashboardInfo) {
        info.push(...adapter.dashboardInfo(settings, live));
    } else if (pub) {
        for (const v of pub.variables) {
            if (!v.value || /token|key|password|secret/i.test(v.env)) continue;
            info.push({ label: v.name, value: String(v.value) });
            if (info.length >= 6) break;
        }
    }
    //the allowlist, when the server has one gmAdmin can read
    if (sources.allowlist && sources.allowlist.type !== 'builtin') {
        try {
            const al = await readList('allowlist');
            const count = `${al.entries.length} player${al.entries.length === 1 ? '' : 's'}`;
            info.push({ label: 'Allowlist', value: al.enabled === null || al.enabled === undefined ? count : `${al.enabled ? 'On' : 'Off'} · ${count}` });
        } catch { }
    }

    const maxPlayers = listMax || Number(txCore.cacheStore.get('fxsRuntime:maxClients')) || live?.maxPlayers || Number(settings.maxPlayers) || null;
    return ctx.send({
        running,
        players: { online: online.length, max: maxPlayers },
        cpu, memoryBytes, memoryLimitBytes, uptimeMs,
        info: info.filter((r) => r.value),
        online: online.sort((a, b) => b.sinceMs - a.sinceMs),
    });
};
void console;
