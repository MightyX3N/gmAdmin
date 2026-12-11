import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { CheckIcon, ChevronLeftIcon, CopyIcon, Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section, StatusPill } from '@/components/gm/bits';
import { useOpenPromptDialog } from '@/hooks/dialogs';
import { act, api, useApi } from '@/pages/hosting/api';
import type { HostNode, NodeGroup } from './HostNodesPage';

type Join = { code: string, command: string, expiresAt: number };
type JoinStatus = { status: 'waiting' | 'expired' | 'joined' | 'online', nodeId?: number, name?: string };

/**
 * Host area > Nodes > Add a machine: one command to run on the new machine, which then shows up by itself
 */
export default function HostAddNodePage() {
    const groups = useApi<NodeGroup[]>('/hosting/node-groups');
    const nodes = useApi<HostNode[]>('/hosting/nodes');
    const openPrompt = useOpenPromptDialog();
    const [groupId, setGroupId] = useState<number | ''>('');
    const [name, setName] = useState('');
    const [join, setJoin] = useState<Join | null>(null);
    const [error, setError] = useState('');
    const [status, setStatus] = useState<JoinStatus>({ status: 'waiting' });
    const [copied, setCopied] = useState(false);
    const made = useRef('');

    //a name nothing has yet: node-2, node-3...
    useEffect(() => {
        if (name || !nodes.data) return;
        let i = nodes.data.length + 1;
        while (nodes.data.some((n) => n.name === `node-${i}`)) i++;
        setName(`node-${i}`);
    }, [nodes.data]);
    useEffect(() => { if (groupId === '' && groups.data?.length) setGroupId(groups.data[0].id); }, [groups.data]);

    //the command, made again when the group or name changes (each works once, for an hour)
    useEffect(() => {
        if (!name.trim() || groupId === '') return;
        const key = `${groupId}|${name.trim()}`;
        const t = setTimeout(async () => {
            if (made.current === key) return;
            made.current = key;
            try {
                const out = await api<Join>('POST', '/hosting/node-joins', { name: name.trim(), groupId });
                setJoin(out); setError(''); setStatus({ status: 'waiting' }); setCopied(false);
            } catch (e) {
                setJoin(null); setError((e as Error).message); made.current = '';
            }
        }, 500);
        return () => clearTimeout(t);
    }, [groupId, name]);

    //waiting for it to call in
    useEffect(() => {
        if (!join || status.status === 'online' || status.status === 'expired') return;
        const t = setInterval(async () => {
            try { setStatus(await api<JoinStatus>('GET', `/hosting/node-joins/${join.code}`)); } catch { }
        }, 3000);
        return () => clearInterval(t);
    }, [join, status.status]);

    const pickGroup = (v: string) => {
        if (v !== 'new') return setGroupId(Number(v));
        openPrompt({
            title: 'New node class', placeholder: 'Premium', submitLabel: 'Add',
            onSubmit: async (gname) => {
                const out = await act<{ id: number }>('POST', '/hosting/node-groups', { name: gname }, `${gname} added.`);
                if (out) { await groups.mutate(); setGroupId(out.id); }
            },
        });
    };
    const copy = async () => {
        if (!join) return;
        try { await navigator.clipboard.writeText(join.command); } catch { }
        setCopied(true);
    };

    return <>
        <Link href="/host/nodes" className="self-start text-sm text-muted-foreground inline-flex gap-1.5 items-center hover:text-foreground"><ChevronLeftIcon className="size-4" />Nodes</Link>
        <PageHeading title="Add a machine" sub="Run one command on the new machine. It shows up here by itself." />
        <Section title="1. Pick its node class">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="an-group" className="text-sm font-medium">Node class</label>
                    <select id="an-group" className="h-10 rounded-md border bg-background px-3 text-sm" value={groupId} onChange={(e) => pickGroup(e.target.value)}>
                        {(groups.data ?? []).map((g) => <option key={g.id} value={g.id}>{g.name}</option>)}
                        <option value="new">New node class…</option>
                    </select>
                </div>
                <div className="flex flex-col gap-1.5">
                    <label htmlFor="an-name" className="text-sm font-medium">Name</label>
                    <Input id="an-name" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
            </div>
        </Section>
        <Section title="2. Run this on the new machine">
            {error ? <div className="text-sm text-destructive-inline">{error}</div> : !join ? <Loader2Icon className="size-5 animate-spin text-muted-foreground" /> : (
                <div className="flex gap-2 flex-wrap">
                    <code data-testid="join-command" className="flex-1 min-w-0 px-3 py-2.5 text-[13px] rounded-md border bg-background overflow-x-auto whitespace-nowrap">{join.command}</code>
                    <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={copy}>{copied ? <CheckIcon className="size-4 mr-2" /> : <CopyIcon className="size-4 mr-2" />}{copied ? 'Copied' : 'Copy'}</Button>
                </div>
            )}
            <p className="text-xs text-muted-foreground m-0">Debian or Ubuntu, 64-bit. It installs Docker and Wings, and joins this panel. The command works once and for 1 hour.</p>
        </Section>
        <Section title="3. Waiting for it">
            <div className="flex gap-2.5 items-center flex-wrap text-sm" data-testid="join-status">
                {status.status === 'waiting' && <><StatusPill kind="installing" />Waiting for {name || 'the machine'} to call in…</>}
                {status.status === 'joined' && <><StatusPill kind="installing" />{status.name} joined. Waiting for its Wings to answer…</>}
                {status.status === 'online' && <><StatusPill kind="online" /><span>{status.name} is a node now.</span><Link href={`/host/nodes/${status.nodeId}`} className="text-blue-300 hover:underline">Its settings</Link></>}
                {status.status === 'expired' && <span className="text-destructive-inline">This command expired. Change the name or node class to make a new one.</span>}
            </div>
        </Section>
    </>;
}
