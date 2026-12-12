import { useState } from 'react';
import { PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { RadioCard } from '@/pages/billing/bits';
import { StackTable } from '@/components/gm/bits';
import { api } from '@/pages/hosting/api';

/** How servers and apps on a machine can be reached (the host sets it per node) */
export type Ways = { local: boolean, playit: boolean, forward: boolean, https: boolean, cloudflare?: boolean, hostDomains: boolean, ownDomains: boolean } & Record<string, boolean | undefined>;
export type DomainOption = { id: number, domain: string, base: string };
export type DnsName = { fqdn: string, kind: 'host' | 'own', domainId: number | null } | null;
export type NameChoice = { kind: 'none' | 'host' | 'own', domainId?: number, label?: string, fqdn?: string };

/** A row of the ports list: what it is, its port on the machine, its kind, and where it goes */
export type PortRow = { key: string, what: string, port: string, proto: string, inside: string, main?: boolean, fixed?: boolean, added?: boolean };

/** Who has a port, and a free one near it (asked of the machine) */
export const checkPort = (q: { port?: number, near?: number, proto: string, app?: string }, server?: string) =>
    api<{ by: string, free: number, error?: string }>('GET', `/gmadmin/ports/check?${new URLSearchParams(Object.entries(q).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => [k, String(v)]))}`, undefined, server ? { server } : {});

/**
 * The ports list of an Address page: each port's number can be changed, extra ones added and removed
 * (a free port is filled in; a taken one says what uses it)
 */
export function PortsTable({ rows, onChange, insideLabel, taken, addForm, choices }: {
    rows: PortRow[], onChange: (rows: PortRow[]) => void, insideLabel: string,
    taken: Record<string, string>, addForm: React.ReactNode,
    /** in a pool: the port is picked from its free ports (a number is never typed in) */
    choices?: number[],
}) {
    return <>
        {/* on a phone each port is a block of its own */}
        <StackTable>
            <table>
                <thead><tr>{['What', 'Port on this machine', 'Kind', insideLabel, ''].map((h, i) => <th key={i}>{h}</th>)}</tr></thead>
                <tbody>
                    {rows.map((r) => (
                        <tr key={r.key} data-port-row={r.what}>
                            <td data-label="What">{r.what}</td>
                            <td data-label="Port on this machine">
                                {r.fixed ? <span className="font-mono">{r.port}</span> : choices ? (
                                    <select aria-label={`Port for ${r.what}`} className="h-10 rounded-md border bg-background px-3 text-sm" value={r.port}
                                        onChange={(e) => onChange(rows.map((x) => x.key === r.key ? { ...x, port: e.target.value } : x))}>
                                        {[...new Set([Number(r.port), ...choices.filter((c) => !rows.some((x) => x.key !== r.key && Number(x.port) === c))])].filter(Boolean).sort((a, b) => a - b).map((c) => <option key={c} value={c}>{c}</option>)}
                                    </select>
                                ) : (
                                    <Input aria-label={`Port for ${r.what}`} inputMode="numeric" className="w-[110px]" value={r.port}
                                        onChange={(e) => onChange(rows.map((x) => x.key === r.key ? { ...x, port: e.target.value.replace(/\D/g, '') } : x))} />
                                )}
                                {taken[r.key] && <div className="text-xs text-amber-300 mt-1">Used by {taken[r.key]}</div>}
                            </td>
                            <td data-label="Kind">{r.proto}</td>
                            <td data-label={insideLabel} className="text-xs text-muted-foreground">{r.inside}</td>
                            <td>{!r.main && !r.fixed && <Button size="sm" variant="outline" onClick={() => onChange(rows.filter((x) => x.key !== r.key))}>Remove</Button>}</td>
                        </tr>
                    ))}
                </tbody>
            </table>
        </StackTable>
        {addForm}
    </>;
}

/** "Add a port": a free port filled in */
export function AddPortButton({ onAdd, children }: { onAdd: () => Promise<void> | void, children?: React.ReactNode }) {
    const [busy, setBusy] = useState(false);
    return (
        <div className="flex gap-2 flex-wrap items-center">
            {children}
            <Button variant="outline" disabled={busy} onClick={async () => { setBusy(true); try { await onAdd(); } finally { setBusy(false); } }}>
                <PlusIcon className="size-4 mr-1.5" />Add a port
            </Button>
            <span className="text-xs text-muted-foreground">A free port is filled in; a taken one says what uses it.</span>
        </div>
    );
}

/** The Name block: no name, a name on one of the host's domains, or an own domain */
export function NameEditor({ value, onChange, domains, ways, current, game, srv }: {
    value: NameChoice, onChange: (v: NameChoice) => void, domains: DomainOption[], ways: Ways, current: DnsName, game: boolean, srv?: string | null,
}) {
    const hostOk = ways.hostDomains && domains.length > 0;
    return (
        <div className="flex flex-col gap-2">
            <RadioCard name="dk" checked={value.kind === 'none'} onChange={() => onChange({ kind: 'none' })} title={game ? 'No name: the address and port' : 'No name'} />
            {hostOk && <>
                <RadioCard name="dk" checked={value.kind === 'host'} onChange={() => onChange({ kind: 'host', domainId: value.domainId ?? domains[0].id, label: value.label ?? '' })}
                    title="A name on one of the host's domains" hint="Made for you at the domain's DNS, and removed again when it changes." />
                {value.kind === 'host' && (
                    <div className="flex gap-2 flex-wrap items-center pl-[30px]">
                        <Input aria-label="Name" className="w-[160px]" value={value.label ?? ''} onChange={(e) => onChange({ ...value, label: e.target.value.toLowerCase().replace(/[^a-z0-9-]/g, '') })} />
                        <span className="text-sm">.</span>
                        <select aria-label="Domain" className="h-10 rounded-md border bg-background px-3 text-sm" value={value.domainId ?? ''} onChange={(e) => onChange({ ...value, domainId: Number(e.target.value) })}>
                            {domains.map((d) => <option key={d.id} value={d.id}>{d.base}</option>)}
                        </select>
                    </div>
                )}
            </>}
            {ways.ownDomains && <>
                <RadioCard name="dk" checked={value.kind === 'own'} onChange={() => onChange({ kind: 'own', fqdn: value.fqdn ?? '' })}
                    title="Your own domain" hint="You make the record at your domain's DNS; gmAdmin shows which and checks it points here." />
                {value.kind === 'own' && (
                    <div className="pl-[30px] max-w-[420px]">
                        <Input aria-label="Your domain" placeholder={game ? 'mc.example.com' : 'films.example.com'} value={value.fqdn ?? ''} onChange={(e) => onChange({ ...value, fqdn: e.target.value })} />
                    </div>
                )}
            </>}
            {current && (
                <div className="rounded-xl border bg-background/40 p-3" data-current-name>
                    <div className="text-sm"><b>{current.fqdn}</b> · ready</div>
                    <div className="text-xs text-muted-foreground">
                        {game ? (srv ? 'An address record and an SRV record with the port, so players type only the name.' : 'Players use the name and the port.')
                            : 'gmAdmin gets the HTTPS certificate for it.'}
                    </div>
                </div>
            )}
        </div>
    );
}

/** The current name as a choice */
export const nameChoiceOf = (n: DnsName, domains: DomainOption[]): NameChoice => !n ? { kind: 'none' }
    : n.kind === 'host' ? { kind: 'host', domainId: n.domainId ?? undefined, label: n.fqdn.slice(0, n.fqdn.length - (domains.find((d) => d.id === n.domainId)?.base.length ?? 0) - 1) }
        : { kind: 'own', fqdn: n.fqdn };
export const sameName = (a: NameChoice, b: NameChoice) => a.kind === b.kind && (a.kind === 'none'
    || (a.kind === 'host' ? a.domainId === b.domainId && (a.label ?? '') === (b.label ?? '') : (a.fqdn ?? '').trim() === (b.fqdn ?? '').trim()));

/** The first way a machine offers, for a new server or app (in the words apps use: home is the local network) */
export const firstAppWay = (w?: Ways | null): 'home' | 'playit' | 'forward' | 'domain' =>
    !w || w.local ? 'home' : w.playit ? 'playit' : w.forward ? 'forward' : 'domain';
