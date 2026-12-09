import { useEffect, useRef, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { api } from '@/pages/hosting/api';

type UpdateStatus = { state: 'running' | 'done' | 'failed', from?: string, error?: string, at: number };
type Check = {
    current: { commit: string, date: string | null }, latest: { commit: string, date: string | null } | null,
    state: 'current' | 'newer' | 'unknown', why?: string, changes: string[], more: number, compareUrl: string | null,
    how: 'command' | 'compose' | 'none', howWhy?: string, dir?: string, update: UpdateStatus | null,
};

const day = (d: string | null | undefined) => d ? new Date(d).toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : null;

/**
 * Host area → Settings → Check for updates: what's new, and Update now (or the commands to run)
 */
export default function UpdatesDialog({ open, onOpenChange }: { open: boolean, onOpenChange: (v: boolean) => void }) {
    const [check, setCheck] = useState<Check | null>(null);
    const [error, setError] = useState('');
    //the update after Update now: started → gmAdmin is away → back (done/failed)
    const [phase, setPhase] = useState<'' | 'starting' | 'away' | 'done' | 'same' | 'failed'>('');
    const [failMsg, setFailMsg] = useState('');
    const fromRef = useRef('');

    useEffect(() => {
        if (!open) return;
        setCheck(null); setError(''); setPhase('');
        api<Check>('GET', '/hosting/updates').then(setCheck).catch((e) => setError((e as Error).message));
    }, [open]);

    //after Update now: wait for gmAdmin to go away and come back, then read how it went
    useEffect(() => {
        if (phase !== 'starting' && phase !== 'away') return;
        let stop = false;
        const startedAt = Date.now();
        const tick = async () => {
            while (!stop) {
                await new Promise((r) => setTimeout(r, 2000));
                try {
                    const st = await api<{ update: UpdateStatus | null, current: string }>('GET', '/hosting/updates/status');
                    if (st.update?.state === 'failed' && st.update.at >= startedAt - 5000) { setFailMsg(st.update.error || 'The update stopped.'); setPhase('failed'); return; }
                    if (st.update?.state === 'done' && st.update.at >= startedAt - 5000) { setPhase(st.current && st.current === fromRef.current ? 'same' : 'done'); return; }
                } catch {
                    setPhase('away');
                }
                if (Date.now() - startedAt > 15 * 60_000) { setFailMsg('gmAdmin didn\'t come back. Look on the machine: sudo gmadmin status'); setPhase('failed'); return; }
            }
        };
        tick();
        return () => { stop = true; };
    }, [phase === 'starting' || phase === 'away']);

    const updateNow = async () => {
        if (!check) return;
        fromRef.current = check.current.commit;
        setPhase('starting');
        try {
            await api('POST', '/hosting/updates/run', {});
        } catch (e) {
            setFailMsg((e as Error).message);
            setPhase('failed');
        }
    };
    const busy = phase === 'starting' || phase === 'away';

    return (
        <Dialog open={open} onOpenChange={(v) => !busy && onOpenChange(v)}>
            <DialogContent className="max-w-xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Updates</DialogTitle>
                    <DialogDescription className="sr-only">Is there a newer gmAdmin</DialogDescription>
                </DialogHeader>
                {error ? <p className="m-0 text-sm text-destructive-inline">{error}</p>
                    : !check ? <div className="flex gap-2 items-center text-sm text-muted-foreground"><Loader2Icon className="size-4 animate-spin" />Checking GitHub…</div>
                        : <div className="flex flex-col gap-3.5" data-update-state={check.state}>
                            {check.state === 'current' && <p className="m-0 text-sm">gmAdmin is up to date{day(check.latest?.date) ? ` (${day(check.latest?.date)})` : ''}.</p>}
                            {check.state === 'unknown' && <p className="m-0 text-sm">Can't tell: {check.why}{day(check.latest?.date) ? ` The newest version is from ${day(check.latest?.date)}.` : ''}</p>}
                            {check.state === 'newer' && <>
                                <p className="m-0 text-sm">A new version of gmAdmin is ready. You have the one from <b>{day(check.current.date) ?? check.current.commit}</b>; the newest is from <b>{day(check.latest?.date) ?? check.latest?.commit}</b>.</p>
                                <div className="text-sm font-semibold">What's new</div>
                                <ul className="m-0 pl-5 text-sm flex flex-col gap-1">
                                    {check.changes.map((c, i) => <li key={i}>{c}</li>)}
                                    {check.more > 0 && <li>… and {check.more} more</li>}
                                </ul>
                                {check.how !== 'none' ? <>
                                    <div className="flex gap-2 flex-wrap">
                                        {!phase && <Button onClick={updateNow}>Update now</Button>}
                                        {check.compareUrl && <Button variant="outline" asChild><a href={check.compareUrl} target="_blank" rel="noreferrer">All changes on GitHub</a></Button>}
                                    </div>
                                    <p className="m-0 text-xs text-muted-foreground">
                                        Apps and game servers keep running. gmAdmin is gone for about a minute, then this page comes back.
                                        {check.how === 'command' ? <> If the new version doesn't start, it goes back by itself. Same as <code>sudo gmadmin update</code>.</> : null}
                                    </p>
                                </> : <>
                                    {check.compareUrl && <div><Button variant="outline" asChild><a href={check.compareUrl} target="_blank" rel="noreferrer">All changes on GitHub</a></Button></div>}
                                    <p className="m-0 text-sm">{check.howWhy ? `${check.howWhy} ` : ''}Run these on the machine, in gmAdmin's folder{check.dir ? <> (<code>{check.dir}</code>)</> : null}:</p>
                                    <pre className="m-0 text-xs bg-secondary rounded-md p-3 overflow-x-auto">docker compose pull{'\n'}docker compose up -d</pre>
                                </>}
                            </>}
                            {phase && (
                                <div className="rounded-lg border bg-secondary/40 p-3 flex flex-col gap-2" data-update-phase={phase}>
                                    <b className="text-sm">{busy ? 'Updating' : phase === 'failed' ? 'The update didn\'t work' : 'Done'}</b>
                                    {busy && <div className="flex gap-2 items-center text-sm text-muted-foreground"><Loader2Icon className="size-4 animate-spin" />
                                        {phase === 'starting' ? 'Downloading the new version…' : 'gmAdmin is restarting with the new version…'}</div>}
                                    {phase === 'done' && <><span className="text-sm">gmAdmin is updated.</span><div><Button size="sm" onClick={() => window.location.reload()}>Reload the page</Button></div></>}
                                    {phase === 'same' && <span className="text-sm">gmAdmin runs the same version as before: the new one didn't start, so it went back. See why on the machine: <code>sudo gmadmin logs</code></span>}
                                    {phase === 'failed' && <span className="text-sm text-destructive-inline">{failMsg}</span>}
                                </div>
                            )}
                        </div>}
            </DialogContent>
        </Dialog>
    );
}
