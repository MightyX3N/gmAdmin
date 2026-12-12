import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { Loader2Icon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { Note, Section, StackTable } from '@/components/gm/bits';
import { RadioCard, CheckRow } from '@/pages/billing/bits';
import { GameTile } from '@/components/gm/GameTile';
import { gb, type Pool } from './poolsApi';
import { cn } from '@/lib/utils';

type Ask = { key: string, ask: string, hint: string, kind: 'select' | 'check' | 'text', options: { value: string, label: string, hint: string }[], default: string | boolean, required: boolean };
type PoolRecipe = {
    id: string, name: string, description: string, needs: { memory: number, disk: number, items: number, ports: number },
    parts: { key: string, name: string, memory: number, disk: number, public: boolean, game: string }[], ask: Ask[],
};
type Resp = { recipes: PoolRecipe[], pools: Pool[], fits: Record<string, Record<string, string | null>> };

const freeText = (p: Pool) => [
    p.size.memory !== null ? `${gb(Math.max(0, p.size.memory - p.used.memory))}` : null,
    p.size.servers !== null ? `${Math.max(0, p.size.servers - p.used.items)} server${p.size.servers - p.used.items === 1 ? '' : 's'} free` : null,
].filter(Boolean).join(', ');

/**
 * Add server · From a recipe: several servers set up together (a Minecraft network) in one of your pools. Everything
 * is checked first: if it doesn't fit, nothing is installed.
 */
export default function PoolRecipePicker() {
    const swr = useApi<Resp>('/gmadmin/pool-recipes');
    const acct = useApi<{ shop?: boolean }>('/gmadmin/account');
    const [rid, setRid] = useState<string | null>(null);
    const [poolId, setPoolId] = useState<number | null>(null);
    const [answers, setAnswers] = useState<Record<string, string | boolean>>({});
    const [names, setNames] = useState('');
    const [busy, setBusy] = useState(false);
    const d = swr.data;
    const recipe = d?.recipes.find((r) => r.id === rid) ?? d?.recipes[0] ?? null;
    useEffect(() => {
        if (!recipe) return;
        setAnswers(Object.fromEntries(recipe.ask.map((a) => [a.key, a.default])));
        setNames(recipe.parts.filter((p) => !p.public).map((p) => p.name).join(', '));
        //the pool it fits in first
        if (d && (poolId === null || !d.pools.some((p) => p.id === poolId))) setPoolId(d.pools.find((p) => !d.fits[recipe.id]?.[p.id])?.id ?? d.pools[0]?.id ?? null);
    }, [recipe?.id, d]);
    if (!d) return <div className="flex justify-center py-12"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;
    if (!d.recipes.length) return <div className="rounded-xl border bg-card p-6 text-sm text-muted-foreground">The host hasn't added any recipes that set up several servers.</div>;
    const pool = d.pools.find((p) => p.id === poolId) ?? null;
    const misfit = recipe && pool ? d.fits[recipe.id]?.[pool.id] ?? null : null;
    const backends = recipe ? recipe.parts.filter((p) => !p.public) : [];
    const run = async () => {
        if (!recipe || !pool) return;
        setBusy(true);
        try {
            const given = names.split(',').map((x) => x.trim());
            const out = await api<{ id: string }>('POST', '/gmadmin/pool-recipes/run', {
                recipeId: recipe.id, poolId: pool.id,
                answers: { ...answers, names: Object.fromEntries(backends.map((p, i) => [p.key, given[i] || p.name])) },
            });
            navigate(`/servers/new/recipe/${out.id}`);
        } catch (error) {
            txToast.error({ title: 'It can\'t be set up', msg: (error as Error).message });
        } finally {
            setBusy(false);
        }
    };
    return <>
        <Section title="Recipe">
            <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))]">
                {d.recipes.map((r) => (
                    <label key={r.id} className={cn('rounded-xl border p-4 flex flex-col gap-1.5 cursor-pointer', r.id === recipe?.id ? 'border-blue-600 bg-blue-950/60' : 'bg-card')} data-recipe={r.id}>
                        <span className="flex gap-2 items-center"><input type="radio" name="rc" checked={r.id === recipe?.id} onChange={() => setRid(r.id)} className="size-4 accent-blue-600" /><b className="flex-1">{r.name}</b></span>
                        <span className="text-xs text-muted-foreground">{r.parts.map((p) => p.name).join(' + ')} · needs {gb(r.needs.memory)}, {r.needs.items} servers{r.needs.ports ? `, ${r.needs.ports} port${r.needs.ports === 1 ? '' : 's'}` : ''}</span>
                    </label>
                ))}
            </div>
        </Section>
        <Section title="Pool">
            {!d.pools.length ? (
                <div className="text-sm flex gap-2 items-center flex-wrap"><span className="flex-1">You don't have a pool yet.</span>{acct.data?.shop && <Button asChild><Link href="/shop">Open the shop</Link></Button>}</div>
            ) : (
                <label className="flex flex-col gap-1 text-sm max-w-[360px]">Pool
                    <select aria-label="Pool" value={poolId ?? ''} onChange={(e) => setPoolId(Number(e.target.value))} className="h-10 rounded-md border bg-background px-3 text-sm">
                        {d.pools.map((p) => <option key={p.id} value={p.id}>{p.label}{freeText(p) ? ` · ${freeText(p)}` : ''}</option>)}
                    </select>
                </label>
            )}
            {misfit && pool && recipe && (
                <div className="rounded-lg border border-red-900 bg-zinc-900 p-3 flex flex-col gap-1.5" data-testid="recipe-misfit">
                    <b className="text-sm">{pool.label} doesn't have room</b>
                    <span className="text-sm">{misfit} Nothing is installed.</span>
                    {acct.data?.shop && pool.sub && <div><Button variant="outline" asChild><Link href={`/account/plans/${pool.sub.id}/change`}>Change plan</Link></Button></div>}
                </div>
            )}
        </Section>
        {recipe && (
            <Section title="Settings">
                <StackTable>
                    <table className="w-full text-sm">
                        <thead><tr><th>Part</th><th>Game</th><th>Memory</th><th>Reached at</th></tr></thead>
                        <tbody>{recipe.parts.map((p) => (
                            <tr key={p.key}>
                                <td><div className="flex gap-2.5 items-center"><GameTile name={p.game} size={28} /><b>{p.name}</b></div></td>
                                <td>{p.game}</td><td>{gb(p.memory)}</td>
                                <td>{p.public ? `${pool?.node?.ip ?? 'the pool\'s address'} (public)` : 'private: only inside the node'}</td>
                            </tr>
                        ))}</tbody>
                    </table>
                </StackTable>
                {backends.length > 0 && (
                    <label className="flex flex-col gap-1 text-sm max-w-[360px]">Names
                        <input value={names} onChange={(e) => setNames(e.target.value)} className="h-10 rounded-md border bg-background px-3" />
                        <span className="text-xs text-muted-foreground">Change the names of {backends.length === 1 ? 'the backend' : 'the backends'}.</span>
                    </label>
                )}
                {recipe.ask.map((a) => a.kind === 'select' ? (
                    <div key={a.key} className="flex flex-col gap-2">
                        <span className="text-sm font-medium">{a.ask}</span>
                        {a.options.map((o) => <RadioCard key={o.value} name={`ask-${a.key}`} checked={answers[a.key] === o.value} onChange={() => setAnswers({ ...answers, [a.key]: o.value })} title={o.label} hint={o.hint || undefined} />)}
                    </div>
                ) : a.kind === 'check' ? (
                    <CheckRow key={a.key} checked={!!answers[a.key]} onChange={(v) => setAnswers({ ...answers, [a.key]: v })} title={a.ask} hint={a.hint || undefined} />
                ) : (
                    <label key={a.key} className="flex flex-col gap-1 text-sm max-w-[360px]">{a.ask}
                        <input value={String(answers[a.key] ?? '')} onChange={(e) => setAnswers({ ...answers, [a.key]: e.target.value })} className="h-10 rounded-md border bg-background px-3" />
                        {a.hint && <span className="text-xs text-muted-foreground">{a.hint}</span>}
                    </label>
                ))}
            </Section>
        )}
        <div><Button disabled={busy || !recipe || !pool || !!misfit || (recipe?.ask.some((a) => a.required && !answers[a.key]) ?? false)} onClick={run}>{busy ? 'Starting…' : `Set it up in ${pool?.label ?? 'a pool'}`}</Button></div>
        <Note>Only the parts marked public get one of the pool's ports. The others are reached only by the servers on the same node.</Note>
    </>;
}
