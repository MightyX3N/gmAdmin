import { Link } from 'wouter';
import { Loader2Icon, PlusIcon } from 'lucide-react';
import { navigate } from 'wouter/use-browser-location';
import { Button } from '@/components/ui/button';
import { useApi } from '@/pages/hosting/api';
import { Meter, Note, PageHeading, Tag } from '@/components/gm/bits';
import { poolMeters, type Pool } from './poolsApi';
import { TransferForm, TransfersWaiting } from './TransfersWaiting';
import { useState } from 'react';

/**
 * Your pools: each lives on one node; its servers and apps share its memory, disk, ports and SQL server
 */
export default function PoolsPage() {
    const swr = useApi<{ pools: Pool[], transfers: any }>('/gmadmin/pools', { refreshInterval: 10000 });
    const acct = useApi<{ shop?: boolean }>('/gmadmin/account');
    const shop = !!acct.data?.shop;
    const pools = swr.data?.pools ?? [];
    const [giving, setGiving] = useState<number | null>(null);
    return <div className="flex flex-col gap-4">
        <PageHeading title="Your pools" sub="Each pool lives on one node. Its servers and apps share its memory, disk, ports and SQL server."
            actions={shop ? <Button variant="outline" onClick={() => navigate('/shop')}><PlusIcon className="size-4 mr-2" />New pool</Button> : null} />
        <TransfersWaiting transfers={swr.data?.transfers ? { incoming: [], outgoing: swr.data.transfers.outgoing } : undefined} onChange={() => swr.mutate()} />
        {!swr.data ? <div className="flex justify-center py-12"><Loader2Icon className="size-7 animate-spin text-muted-foreground" /></div>
            : !pools.length ? (
                <div className="rounded-xl border bg-card p-8 text-center flex flex-col gap-3 items-center">
                    <b>You don't have a pool yet</b>
                    <span className="text-sm text-muted-foreground">{shop ? 'A pool is a plan in the shop: pick its size and where it runs.' : 'Ask the host for one.'}</span>
                    {shop && <Button onClick={() => navigate('/shop')}>Open the shop</Button>}
                </div>
            ) : (
                <div className="grid gap-4 grid-cols-[repeat(auto-fit,minmax(min(100%,460px),1fr))]">
                    {pools.map((p) => (
                        <article key={p.id} className="rounded-xl border bg-card p-4 flex flex-col gap-3" data-pool={p.label}>
                            <div className="flex gap-2 items-center flex-wrap">
                                <h2 className="m-0 text-lg font-semibold flex-1">{p.label}</h2>
                                {p.status === 'paused' && <Tag tone="amber">Paused: not paid</Tag>}
                                {p.status === 'moving' && <Tag tone="amber">Moving</Tag>}
                                <Tag tone="blue">{p.plan || 'Pool'}</Tag>
                            </div>
                            {poolMeters(p).length > 0 && (
                                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,160px),1fr))]">
                                    {poolMeters(p).map((m) => (
                                        <div key={m.label} className="flex flex-col gap-1 min-w-0">
                                            <div className="text-xs flex justify-between gap-1.5"><span className="text-muted-foreground">{m.label}</span><span>{m.used} of {m.total}</span></div>
                                            <Meter pct={m.pct} />
                                        </div>
                                    ))}
                                </div>
                            )}
                            {[
                                ['Location', p.node ? p.node.name : 'No node'],
                                ['Own IP', p.ownIp ? <code>{p.ownIp}</code> : <span className="text-muted-foreground">None</span>],
                                ['SQL server', p.sqlServer ? `MariaDB · ${p.used.databases} database${p.used.databases === 1 ? '' : 's'}`
                                    : <span className="text-muted-foreground">{p.sql ? 'None · install one from a server\'s Databases tab' : 'Not in its plan'}</span>],
                                ...(p.endsAt ? [['Ends', new Date(p.endsAt).toLocaleDateString()]] : []),
                            ].map(([k, v]) => (
                                <div key={String(k)} className="text-sm flex gap-2.5 flex-wrap"><span className="text-muted-foreground w-[90px]">{k}</span><span className="flex-1 min-w-[160px]">{v}</span></div>
                            ))}
                            <div className="flex gap-2 flex-wrap">
                                <Button variant="outline" asChild><Link href={`/account/pools/${p.id}/ports`}>Ports</Link></Button>
                                <Button variant="outline" asChild><Link href={`/account/pools/${p.id}/location`}>Location</Link></Button>
                                {shop && p.sub && <Button asChild><Link href={`/account/plans/${p.sub.id}/change`}>Change plan</Link></Button>}
                                <Button variant="outline" onClick={() => setGiving(giving === p.id ? null : p.id)}>Transfer</Button>
                            </div>
                            {giving === p.id && (
                                <TransferForm kind="pool" id={p.id} title={`Transfer the pool ${p.label}`}
                                    text={`The pool${p.sub ? ', its plan' : ''} and everything in it (${p.used.items} server${p.used.items === 1 ? '' : 's'} and apps${p.sqlServer ? ', its ports and SQL server' : ' and its ports'}) become theirs.${p.sub?.paidUntil ? ` Its plan is paid until ${new Date(p.sub.paidUntil).toLocaleDateString()}; after that they pay it, or cancel.` : ''}`}
                                    onDone={() => { setGiving(null); swr.mutate(); }} onCancel={() => setGiving(null)} />
                            )}
                        </article>
                    ))}
                </div>
            )}
        <Note>Servers in two places means two pools.{shop ? ' A new pool is a new plan in the shop.' : ''}</Note>
    </div>;
}
