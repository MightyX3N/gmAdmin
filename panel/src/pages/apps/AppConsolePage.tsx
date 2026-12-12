import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { Loader2Icon, TerminalIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Note, PageHeading } from '@/components/gm/bits';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { can, useApp, useAppId } from './appsApi';

type Ran = { cmd: string, out: string, code: number };

/**
 * An app's Console, like a game's: what its containers print, live, and a line to run commands inside it (as the
 * app's own user). Older lines are in Files → logs, one file a day.
 */
export default function AppConsolePage() {
    const id = useAppId();
    const app = useApp(id, 30_000);
    const d = app.data;
    const parts = d?.parts.map((p) => p.service) ?? [];
    const [part, setPart] = useState('');
    const swr = useApi<{ log: string }>(d && can(d, 'app.logs') ? `/gmadmin/apps/${id}/logs` : null, { refreshInterval: 4000 });
    const [ran, setRan] = useState<Ran[]>([]);
    const [cmd, setCmd] = useState('');
    const [busy, setBusy] = useState(false);
    const ref = useRef<HTMLDivElement>(null);
    const [stick, setStick] = useState(true);
    useEffect(() => { if (stick) ref.current?.scrollTo({ top: ref.current.scrollHeight }); }, [swr.data?.log, ran.length, part]);
    if (!d) return <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    if (!can(d, 'app.logs')) return <p className="text-sm text-muted-foreground">You don't have permission to see this app's console.</p>;
    const canRun = can(d, 'app.settings');
    //compose prefixes each line with its part ("jellyfin  | ..."): one part shows only its lines, without the prefix
    const lines = (swr.data?.log ?? '').split('\n').filter((l) => l.trim());
    const prefixOf = (l: string) => (l.includes('|') ? l.slice(0, l.indexOf('|')).trim() : '');
    const isPart = (l: string, p: string) => { const x = prefixOf(l); return x === p || x.startsWith(`${p}-`) || x.includes(`-${p}-`) || x.endsWith(`-${p}`); };
    const strip = (l: string) => (l.includes('|') ? l.slice(l.indexOf('|') + 1).replace(/^ /, '') : l);
    const shown = part ? lines.filter((l) => isPart(l, part)).map(strip) : parts.length <= 1 ? lines.map(strip) : lines;
    const run = async () => {
        const c = cmd.trim();
        if (!c) return;
        setBusy(true);
        try {
            const out = await api<{ code: number, out: string }>('POST', `/gmadmin/apps/${id}/console`, { command: c, part });
            setRan((r) => [...r, { cmd: c, out: out.out, code: out.code }]);
            setCmd('');
            setStick(true);
        } catch (e) {
            txToast.error({ title: 'It didn\'t run', msg: (e as Error).message });
        } finally {
            setBusy(false);
        }
    };
    return <>
        <PageHeading title="Console" sub="What the app prints, live. Older lines are in Files → logs." />
        {canRun && (
            <div className="rounded-xl border bg-zinc-900 p-3.5 flex gap-2.5 items-center flex-wrap">
                <TerminalIcon className="size-[18px] text-blue-300 shrink-0" />
                <span className="text-sm flex-1 min-w-[240px]">Commands <b>run inside its container</b> (like <code>ls /config</code>), as the app's own user, and go in History.</span>
            </div>
        )}
        <div ref={ref} onScroll={(e) => { const el = e.currentTarget; setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 40); }}
            className="rounded-xl border bg-[#0c0c0e] p-3.5 font-mono text-[13px] leading-relaxed text-zinc-300 h-[calc(100vh-420px)] min-h-[300px] overflow-auto" data-testid="app-console">
            {!swr.data ? 'Loading…' : !shown.length && !ran.length ? 'Nothing printed yet.' : null}
            {shown.map((l, i) => <div key={i} className="whitespace-pre-wrap [overflow-wrap:anywhere]">{l}</div>)}
            {ran.map((r, i) => (
                <div key={`r${i}`}>
                    <div className="whitespace-pre-wrap text-blue-300">$ {r.cmd}</div>
                    {r.out && <div className="whitespace-pre-wrap [overflow-wrap:anywhere]">{r.out.replace(/\n$/, '')}</div>}
                    <div className="whitespace-pre-wrap text-zinc-500">[gmAdmin] Command finished (exit {r.code})</div>
                </div>
            ))}
        </div>
        {canRun && (
            <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); run(); }}>
                <input aria-label="Command" placeholder="Run a command inside the app" value={cmd} onChange={(e) => setCmd(e.target.value)} disabled={busy}
                    className="flex-1 min-w-0 h-10 rounded-md border bg-background px-3 text-sm font-mono" />
                <Button type="submit" disabled={busy || !cmd.trim()}>{busy ? <Loader2Icon className="size-4 animate-spin" /> : 'Run'}</Button>
            </form>
        )}
        <div className="flex gap-2 flex-wrap">
            {can(d, 'app.files') && <Button variant="outline" asChild><Link href={`/app/${id}/files?path=${encodeURIComponent('/logs')}`}>Older logs in Files → logs</Link></Button>}
            {parts.length > 1 && (
                <select aria-label="Part" value={part} onChange={(e) => setPart(e.target.value)} className="h-10 rounded-md border bg-background px-3 text-sm">
                    <option value="">All parts</option>
                    {parts.map((p) => <option key={p} value={p}>{p}</option>)}
                </select>
            )}
        </div>
        <Note>Apps with more than one part (an app and its database) show them together; pick one to see only it{canRun ? ', and commands then run in that part' : ''}.</Note>
    </>;
}
