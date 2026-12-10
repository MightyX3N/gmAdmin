import { Segmented } from '@/components/gm/bits';
import { cn } from '@/lib/utils';
import { durText, num, PERIOD_ADJ, PERIODS, type Period, type Prices } from './bits';

export type PlansOffer = {
    name: string, rates: Record<string, number>, credits: { total: number }, inUse: boolean, isHost: boolean,
    plans: { id: number, name: string, kind?: 'both' | 'games' | 'apps', groupId: number | null, prices: Prices, gives: string[], games: number[] | null, whole: boolean, memory: number | null, disk: number | null, cpu: number | null, servers: number | null, billed: 'exists' | 'running', locked: boolean }[],
    withRoom: { id: number, planId?: number, name: string, kind?: 'both' | 'games' | 'apps', groupId: number | null, whole: boolean, period: string, games: number[] | null, memory: number | null, disk: number | null, cpu: number | null, serversLeft: number | null }[],
    free: { groupId: number | null, planId: number, name: string, kind?: 'both' | 'games' | 'apps', blocked: string | null, games: number[] | null, gives: string[], memory: number | null, disk: number | null, cpu: number | null, time: { total: number, per: string }, locked: boolean } | null,
    /** the account's own pool from the host: what is left of it (null: no limit) */
    pool?: { memory: number | null, disk: number | null, cpu: number | null } | null,
    owner: { id: number, username: string }, owners: { id: number, username: string }[],
    nodes: { id: number, name: string, groupId: number | null }[],
};
export type PlanChoice = { kind: 'new', planId: number } | { kind: 'sub', id: number } | { kind: 'free' } | { kind: 'pool' };

/** Only what a recipe's plans allow (null: every plan; the pool and other plans aren't offered with it) */
export const limitOffer = (offer: PlansOffer, plans: number[] | null | undefined): PlansOffer => !plans ? offer : {
    ...offer,
    pool: null,
    plans: offer.plans.filter((p) => plans.includes(p.id)),
    withRoom: offer.withRoom.filter((s) => s.planId !== undefined && plans.includes(s.planId)),
    free: offer.free && plans.includes(offer.free.planId) ? offer.free : null,
};

/** What the picked choice costs now (credits) */
export const choiceCost = (offer: PlansOffer, choice: PlanChoice | null, period: Period) => {
    if (!choice || choice.kind !== 'new') return 0;
    return offer.plans.find((p) => p.id === choice.planId)?.prices[period] ?? 0;
};
/** The most a new server can have on the picked choice */
export const choiceLimits = (offer: PlansOffer, choice: PlanChoice | null) => {
    if (!choice) return null;
    if (choice.kind === 'pool') return offer.pool ? { memory: offer.pool.memory, disk: offer.pool.disk, cpu: offer.pool.cpu, servers: null } : null;
    if (choice.kind === 'free') return offer.free ? { memory: offer.free.memory, disk: offer.free.disk, cpu: offer.free.cpu, servers: 1 } : null;
    if (choice.kind === 'sub') {
        const s = offer.withRoom.find((x) => x.id === choice.id);
        return s ? { memory: s.memory, disk: s.disk, cpu: s.cpu, servers: s.serversLeft } : null;
    }
    const p = offer.plans.find((x) => x.id === choice.planId);
    return p ? { memory: p.memory, disk: p.disk, cpu: p.cpu, servers: p.servers } : null;
};
/** The machines a server on the picked choice can go on (none for a whole node: it goes on that node) */
export const choiceNodes = (offer: PlansOffer, choice: PlanChoice | null) => {
    if (!choice || choice.kind === 'pool') return [];
    let group: number | null | undefined;
    if (choice.kind === 'free') group = offer.free?.groupId;
    else if (choice.kind === 'sub') { const s = offer.withRoom.find((x) => x.id === choice.id); if (!s || s.whole) return []; group = s.groupId; }
    else { const p = offer.plans.find((x) => x.id === choice.planId); if (!p || p.whole) return []; group = p.groupId; }
    return offer.nodes.filter((n) => n.groupId === group);
};
export const choiceName = (offer: PlansOffer, choice: PlanChoice | null) => {
    if (!choice) return '';
    if (choice.kind === 'pool') return 'Your pool';
    if (choice.kind === 'free') return offer.free?.name ?? 'Free';
    if (choice.kind === 'sub') return offer.withRoom.find((x) => x.id === choice.id)?.name ?? '';
    return offer.plans.find((x) => x.id === choice.planId)?.name ?? '';
};

const gbText = (mb: number) => mb >= 1024 ? `${num(+(mb / 1024).toFixed(1))} GB` : `${num(mb)} MB`;

/** A plan fits a game (its games, and not an apps-only plan), or an app (gameId 'app': not a games-only plan) */
const fits = (games: number[] | null, gameId: number | 'app', kind?: string) => gameId === 'app'
    ? kind !== 'games'
    : kind !== 'apps' && (!games || games.includes(gameId));

function Card({ on, ok, onPick, title, gives, price, testId }: { on: boolean, ok: boolean, onPick: () => void, title: string, gives: string, price: string, testId: string }) {
    return (
        <button type="button" onClick={() => ok && onPick()} aria-pressed={on} disabled={!ok} data-plan-card={testId}
            className={cn('text-left rounded-xl border bg-card p-4 flex flex-col gap-1.5 min-w-0 transition-colors',
                on ? 'border-blue-600 bg-blue-950' : ok ? 'hover:border-accent' : 'opacity-50 cursor-not-allowed')}>
            <b>{title}</b>
            <span className="text-xs text-muted-foreground">{gives}</span>
            <span className="font-bold">{price}</span>
        </button>
    );
}

/**
 * Add server (accounts): how often to pay, and the plan. Plans the account has with room, and a free server, come first.
 */
export default function PlanPicker({ offer, gameId, period, setPeriod, choice, setChoice }: {
    offer: PlansOffer, gameId: number | 'app', period: Period, setPeriod: (p: Period) => void, choice: PlanChoice | null, setChoice: (c: PlanChoice) => void,
}) {
    const offered = PERIODS.filter((p) => offer.plans.some((pl) => pl.prices[p] !== undefined));
    const notOffered = (p: Period) => `Not offered ${PERIOD_ADJ[p].toLowerCase()}`;
    return <>
        {offered.length > 0 && (
            <Segmented label="Pay" value={period} onChange={setPeriod} options={offered.map((p) => ({ id: p, label: PERIOD_ADJ[p] }))} />
        )}
        <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,220px),1fr))]">
            {offer.pool && (
                <Card testId="pool" on={choice?.kind === 'pool'} ok onPick={() => setChoice({ kind: 'pool' })} title="Your pool"
                    gives={['From the host', offer.pool.memory !== null ? `${gbText(offer.pool.memory)} RAM` : 'any RAM', offer.pool.disk !== null ? `${gbText(offer.pool.disk)} storage left` : 'any storage'].join(' · ')}
                    price="No credits" />
            )}
            {offer.withRoom.filter((s) => fits(s.games, gameId, s.kind)).map((s) => (
                <Card key={`s${s.id}`} testId={`sub-${s.id}`} on={choice?.kind === 'sub' && choice.id === s.id} ok onPick={() => setChoice({ kind: 'sub', id: s.id })}
                    title={`Your ${s.name}`} gives={[s.serversLeft !== null ? `room for ${s.serversLeft} more server${s.serversLeft === 1 ? '' : 's'}` : 'room for more servers', s.disk !== null ? `${num(Math.round(s.disk / 1024))} GB storage left` : ''].filter(Boolean).join(' · ')}
                    price="Already paid" />
            ))}
            {offer.free && fits(gameId === 'app' ? null : offer.free.games, gameId, offer.free.kind) && (
                <Card testId="free" on={choice?.kind === 'free'} ok={!offer.free.blocked} onPick={() => setChoice({ kind: 'free' })}
                    title={offer.free.name} gives={[...offer.free.gives.slice(0, 2), `${durText(offer.free.time.total)} a ${offer.free.time.per}`].join(' · ')}
                    price={offer.free.blocked ?? 'Free'} />
            )}
            {offer.plans.filter((p) => fits(p.games, gameId, p.kind)).map((p) => {
                const price = p.prices[period];
                return (
                    <Card key={p.id} testId={p.name} on={choice?.kind === 'new' && choice.planId === p.id} ok={price !== undefined} onPick={() => setChoice({ kind: 'new', planId: p.id })}
                        title={p.name} gives={[...p.gives.slice(0, -1), p.billed === 'running' ? 'billed only while running' : ''].filter(Boolean).join(' · ')}
                        price={price !== undefined ? `${num(price)} ${offer.name}` : notOffered(period)} />
                );
            })}
        </div>
        <p className="text-xs text-muted-foreground m-0">{offer.pool || offer.withRoom.length ? 'Your pool and plans the host gave you come first. ' : ''}Plans and prices are set by the host. A plan the host doesn't offer for this period is greyed out.</p>
    </>;
}
