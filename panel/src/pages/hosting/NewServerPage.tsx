import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { ArrowLeftIcon, BookOpenIcon, ChevronLeftIcon, GamepadIcon, Loader2Icon, PlusIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { act, formatMb, minText, startSize, useApi, type Game, type PoolInfo, type Server, type User } from "./api";
const capFirst = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
import { Empty, Field, SizeInput, PageTitle, PoolBars } from "./bits";
import { PageHeading, Section, Segmented } from "@/components/gm/bits";
import AppStorePicker from "@/pages/apps/AppStorePicker";
import { switchServer } from "@/lib/currentServer";
import { LocalNodeDialog, type LocalNodeState } from "./NodesPage";
import type { RecipeInfo } from "@/pages/gmadmin/WelcomePage";
import PlanPicker, { choiceCost, choiceLimits, choiceName, choiceNodes, limitOffer, type PlanChoice, type PlansOffer } from "@/pages/billing/PlanPicker";
import { RecipeFolders, type SlotPick } from "./RecipeFolders";
import { num, PERIODS, type Period } from "@/pages/billing/bits";

/**
 * No node yet: this machine (Wings inside gmAdmin), or why it can't be one
 */
function NoNodeCard({ onAdded }: { onAdded: () => void }) {
    const localSwr = useApi<LocalNodeState>('/hosting/local-node', { refreshInterval: 5000 });
    const [open, setOpen] = useState(false);
    const local = localSwr.data;
    return (
        <Card className="p-6 text-sm grid gap-3" data-testid="no-node">
            {local?.available && !local.dockerSocket ? (
                <div>
                    Game servers run in their own Docker containers, and gmAdmin can't reach Docker here. Give the gmAdmin container
                    Docker's socket (<span className="font-mono">/var/run/docker.sock:/var/run/docker.sock</span>), like
                    the <span className="font-mono">docker-compose.yml</span> in the gmAdmin repository does.
                </div>
            ) : local?.available && local.online && local.defaults ? (<>
                <div>Game servers run on a node, and this machine can be one.</div>
                <div><Button onClick={() => setOpen(true)} data-testid="no-node-use-local">Use this machine</Button></div>
                <LocalNodeDialog state={local} open={open} onOpenChange={setOpen} onAdded={() => { setOpen(false); onAdded(); }} />
            </>) : local?.available ? (
                <div className="flex items-center gap-2"><Loader2Icon className="size-4 animate-spin" />Waiting for Wings on this machine to start, then it becomes the first node.</div>
            ) : (
                <div>
                    There's no node yet. Add a machine on the <Link href="/nodes" className="text-accent hover:underline">Nodes</Link> page.
                </div>
            )}
        </Card>
    );
}

export function VariableFields({ variables, values, onChange, editableOnly }: {
    variables: Game['variables'];
    values: Record<string, string>;
    onChange: (env: string, value: string) => void;
    editableOnly?: boolean;
}) {
    const shown = variables.filter((v) => v.userViewable || !editableOnly);
    if (!shown.length) return null;
    return (
        <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
            {shown.map((v) => {
                const editable = v.userEditable || !editableOnly;
                const inRule = v.rules.find((r) => r.startsWith('in:'));
                const isBool = v.rules.includes('boolean');
                const value = values[v.env] ?? v.default;
                return (
                    <Field key={v.env} label={v.name} hint={<>{v.description} <span className="font-mono">{v.env}</span></>}>
                        {inRule || isBool ? (
                            <select
                                className="h-10 rounded-md border border-input bg-background px-3 text-sm disabled:opacity-60"
                                value={value}
                                disabled={!editable}
                                onChange={(e) => onChange(v.env, e.target.value)}
                            >
                                {(isBool ? ['1', '0'] : inRule!.slice(3).split(',')).map((o) => (
                                    <option key={o} value={o}>{isBool ? (o === '1' ? 'Yes' : 'No') : o}</option>
                                ))}
                            </select>
                        ) : (
                            <Input value={value} disabled={!editable} onChange={(e) => onChange(v.env, e.target.value)} />
                        )}
                    </Field>
                );
            })}
        </div>
    );
}

/** Games gmAdmin does more for than run them, shown on their cards */
export const gameBadge = (name: string) => {
    if (/garry'?s mod/i.test(name)) return { text: 'gmAdmin addon', title: 'In-game admin menu, players, bans, Workshop and addons in the panel' };
    if (/^(paper|purpur|spigot|folia|velocity|bungeecord|waterfall)/i.test(name)) return { text: 'Plugins in the panel', title: 'Install plugins from Modrinth on its Plugins page' };
    if (/^(fabric|quilt|forge|neoforge)/i.test(name)) return { text: 'Mods in the panel', title: 'Install mods from Modrinth on its Mods page' };
    if (/^(mohistmc|magma|ketting)/i.test(name)) return { text: 'Mods + plugins in the panel', title: 'Install mods and plugins from Modrinth' };
    return null;
};
//Shown first, in this order, when they are there
const POPULAR = [
    /^garrys mod$/i, /^paper$/i, /^fabric$/i, /^forge minecraft$/i, /^vanilla minecraft$/i, /^rust$/i, /^counter-strike 2$/i,
    /^valheim$/i, /^palworld$/i, /^project zomboid$/i, /^7 days to die$/i, /^ark: survival evolved$/i, /^terraria vanilla$/i,
    /^satisfactory$/i, /^enshrouded$/i, /^factorio$/i, /^don't starve together$/i, /^unturned$/i, /^team fortress 2$/i, /^v rising$/i,
];

type PickableGame = Game & { fromLibrary?: string };

function GameCard({ g, onPick }: { g: PickableGame, onPick: (g: PickableGame) => void }) {
    return (
        <button type="button" onClick={() => onPick(g)} className="text-left rounded-xl border bg-card p-4 flex gap-2.5 items-center min-w-0 hover:border-accent transition-colors" data-game={g.name} title={g.description}>
            <GamepadIcon className="size-5 shrink-0" />
            <span className="min-w-0"><b className="text-sm block [overflow-wrap:anywhere]">{g.name}</b><span className="text-xs text-muted-foreground">{g.category}</span></span>
        </button>
    );
}

function RecipeCard({ r, onPick }: { r: RecipeInfo, onPick: (r: RecipeInfo) => void }) {
    return (
        <button type="button" onClick={() => onPick(r)} className="text-left rounded-xl border bg-card p-4 flex flex-col gap-1.5 min-w-0 hover:border-accent transition-colors" data-recipe={r.id}>
            <b>{r.name}</b>
            <span className="text-xs text-muted-foreground">{r.game.name}</span>
            <span className="text-sm text-muted-foreground line-clamp-2">{r.description}</span>
        </button>
    );
}

function GamePicker({ games, onPick, recipes, onPickRecipe }: {
    games: PickableGame[], onPick: (g: PickableGame) => void, recipes: RecipeInfo[], onPickRecipe: (r: RecipeInfo) => void,
}) {
    const [search, setSearch] = useState('');
    const t = search.trim().toLowerCase();
    //the well-known ones first
    const rank = (g: PickableGame) => { const i = POPULAR.findIndex((re) => re.test(g.name.trim())); return i === -1 ? POPULAR.length : i; };
    const sorted = useMemo(() => [...games].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name)), [games]);
    const filtered = sorted.filter((g) => !t || g.name.toLowerCase().includes(t) || g.category.toLowerCase().includes(t) || g.description.toLowerCase().includes(t));
    const shownRecipes = recipes.filter((r) => !t || r.name.toLowerCase().includes(t) || r.game.name.toLowerCase().includes(t));
    return <>
        <Input aria-label="Search games" placeholder="Search games" className="max-w-[420px]" value={search} onChange={(e) => setSearch(e.target.value)} />
        {shownRecipes.length > 0 && (
            <Section title="Ready-made">
                <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))]" data-testid="recipes">
                    {shownRecipes.map((r) => <RecipeCard key={r.id} r={r} onPick={onPickRecipe} />)}
                </div>
            </Section>
        )}
        <Section title="Games">
            {!filtered.length ? (
                <div className="text-sm text-muted-foreground">{games.length ? 'No games match your search.' : 'The host hasn\'t added any games.'}</div>
            ) : (
                <div className="grid gap-3 grid-cols-[repeat(auto-fill,minmax(min(100%,200px),1fr))]">
                    {filtered.map((g) => <GameCard key={g.uuid} g={g} onPick={onPick} />)}
                </div>
            )}
        </Section>
    </>;
}

type NodeOption = { id: number, name: string, local: boolean, acceptsNew: boolean };

/**
 * A new server on a node: pick a game from the library, then its resources and settings.
 * gmAdmin runs it like any other server (console, players, restarts...), Wings hosts its container.
 */
type LibraryEntry = { file: string, name: string, category: string, description: string, uuid: string, minMemory?: number, minDisk?: number, installed: boolean };
type AccountResp = {
    hosting: boolean;
    isFullAdmin?: boolean;
    canCreate?: boolean;
    games?: Game[];
    pool?: PoolInfo & { canCreate: boolean };
    plansInUse?: boolean;
};

export default function NewServerPage() {
    //full admins pick from the whole library and the node; accounts (hosting) from the enabled games, in their pool
    const accountSwr = useApi<AccountResp>('/gmadmin/account');
    const isFull = !!accountSwr.data?.isFullAdmin;
    const [, setLocation] = useLocation();
    const search = useSearch();
    const gamesSwr = useApi<Game[]>(isFull ? '/hosting/games' : null);
    const nodesSwr = useApi<NodeOption[]>(isFull ? '/hosting/nodes' : null);
    //full admins also see the whole library: a game not added yet is added when picked
    const libSwr = useApi<LibraryEntry[]>(isFull ? '/hosting/games/library' : null);
    const games: PickableGame[] = useMemo(() => {
        const added: PickableGame[] = isFull ? gamesSwr.data ?? [] : accountSwr.data?.games ?? [];
        if (!isFull) return added;
        const have = new Set(added.map((g) => g.uuid));
        const extra = (libSwr.data ?? []).filter((e) => !have.has(e.uuid)).map((e) => ({
            id: -1, uuid: e.uuid, name: e.name, category: e.category, description: e.description,
            minimums: { memory: e.minMemory ?? null, disk: e.minDisk ?? null, cpu: 0 },
            fromLibrary: e.file,
        } as unknown as PickableGame));
        return [...added, ...extra];
    }, [isFull, gamesSwr.data, accountSwr.data, libSwr.data]);
    //plans: accounts pick one (and can make servers for someone who shares that with them)
    const [ownerId, setOwnerId] = useState<number | null>(null);
    const usePlans = !isFull && !!accountSwr.data?.plansInUse;
    const offerSwr = useApi<PlansOffer>(usePlans ? `/gmadmin/plans${ownerId ? `?owner=${ownerId}` : ''}` : null, { keepPreviousData: true });
    const [recipe, setRecipe] = useState<RecipeInfo | null>(null);
    //a recipe for some plans only: only those are offered with it
    const offer = useMemo(() => offerSwr.data && limitOffer(offerSwr.data, recipe?.plans), [offerSwr.data, recipe?.id]);
    const [picks, setPicks] = useState<Record<string, SlotPick>>({});
    const [period, setPeriod] = useState<Period>('month');
    const [choice, setChoice] = useState<PlanChoice | null>(null);
    useEffect(() => {
        if (!offer) return;
        const offered = PERIODS.filter((p) => offer.plans.some((pl) => pl.prices[p] !== undefined));
        if (offered.length && !offered.includes(period)) setPeriod(offered.includes('month') ? 'month' : offered[0]);
        //the account's own pool comes first; a choice the recipe doesn't allow is dropped
        if (choice?.kind === 'pool' && !offer.pool) setChoice(null);
        else if (choice?.kind === 'free' && !offer.free) setChoice(null);
        else if (choice?.kind === 'new' && !offer.plans.some((p) => p.id === choice.planId)) setChoice(null);
        else if (choice?.kind === 'sub' && !offer.withRoom.some((x) => x.id === choice.id)) setChoice(null);
        else if (offer.pool && !choice) setChoice({ kind: 'pool' });
    }, [offer]);
    const pool = !isFull && !usePlans ? accountSwr.data?.pool : undefined;
    const [game, setGame] = useState<Game | null>(null);
    const [name, setName] = useState('');
    const [memory, setMemory] = useState<number | null>(0);
    const [disk, setDisk] = useState<number | null>(0);
    const [cpu, setCpu] = useState('0');
    const [image, setImage] = useState('');
    const [nodeId, setNodeId] = useState<number | ''>('');
    const [startAfter, setStartAfter] = useState(true);
    const [env, setEnv] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);
    const recipes = useApi<RecipeInfo[]>('/gmadmin/recipes').data ?? [];
    const nodes = (nodesSwr.data ?? []).filter((n) => n.acceptsNew);

    const pick = async (picked: PickableGame, withRecipe: RecipeInfo | null = null) => {
        let g: Game = picked;
        if (picked.fromLibrary) {
            //add it to this gmAdmin's games first
            const out = await act('POST', '/hosting/games/library/import', { files: [picked.fromLibrary] });
            if (!out) return;
            const fresh = await gamesSwr.mutate();
            const added = fresh?.find((x) => x.uuid === picked.uuid);
            if (!added) return;
            g = added;
            libSwr.mutate();
        }
        setGame(g);
        setRecipe(withRecipe);
        setName(`My ${withRecipe?.name ?? g.name} server`.slice(0, 64));
        //start at the game's minimum
        setMemory(startSize(g.minimums.memory, g.measured?.memory, 2048));
        setDisk(Math.max(startSize(g.minimums.disk, g.measured?.disk, 10240), 10240));
        setCpu(String(g.minimums.cpu || 0));
        setImage(Object.values(g.images)[0] ?? '');
        setEnv(envFor(g, withRecipe));
    };
    //the game's settings, with the ones a recipe sets
    const envFor = (g: Game, r: RecipeInfo | null) => ({
        ...Object.fromEntries(g.variables.map((v) => [v.env, v.default])),
        ...(r?.variables ?? {}),
    });
    const pickRecipe = (r: RecipeInfo) => {
        const g = games.find((x) => x.uuid === r.game.uuid);
        if (g) pick(g, r);
    };
    //?recipe=<id> (from the setup screen)
    const wantRecipe = new URLSearchParams(window.location.search).get('recipe');
    const [autoPicked, setAutoPicked] = useState(false);
    useEffect(() => {
        if (!wantRecipe || autoPicked || game) return;
        const r = recipes.find((x) => x.id === wantRecipe);
        if (r && games.some((x) => x.uuid === r.game.uuid)) {
            setAutoPicked(true);
            pickRecipe(r);
        }
    }, [wantRecipe, recipes, games]);
    const gameRecipes = game ? recipes.filter((r) => r.game.uuid === game.uuid) : [];
    //a plan gives the server its RAM and CPU; storage is shared out between the servers the plan has room for
    const limits = offer ? choiceLimits(offer, choice) : null;
    useEffect(() => {
        if (!limits || !game || choice?.kind === 'pool') return;
        if (limits.memory !== null) setMemory(limits.memory);
        if (limits.disk !== null) setDisk(limits.servers && limits.servers > 1 ? Math.floor(limits.disk / limits.servers) : limits.disk);
        setCpu(String(limits.cpu ?? 0));
        if (offer && nodeId && !choiceNodes(offer, choice).some((n) => n.id === nodeId)) setNodeId('');
    }, [choice && JSON.stringify(choice), game?.id]);
    const cost = offer ? choiceCost(offer, choice, period) : 0;
    const short = !!offer && cost > offer.credits.total;

    const create = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!game) return;
        setBusy(true);
        const planPart = !usePlans || !choice ? {}
            : choice.kind === 'pool' ? { pool: true }
            : choice.kind === 'sub' ? { subscriptionId: choice.id }
                : choice.kind === 'free' ? { planId: offer?.free?.planId, period: 'free' }
                    : { planId: choice.planId, period };
        const out = await act<{ id: string }>('POST', '/gmadmin/servers/add', {
            where: 'node', name, gameId: game.id, memory, disk, cpu: Number(cpu) || 0, image,
            environment: env, nodeId: nodeId || undefined, startOnCompletion: startAfter, recipe: recipe?.id,
            ownerId: ownerId ?? undefined, ...planPart,
            folders: recipe?.slots?.length ? picks : undefined,
        }, 'Server created, it is installing now.');
        setBusy(false);
        //open the new server: its console shows the install
        if (out?.id) switchServer(out.id, '/server/console');
    };

    const fmt = (mb: number | null) => mb ? (mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB` : `${mb} MB`) : mb === 0 ? '0 MB' : 'no limit';
    const nodeName = nodeId ? nodes.find((n) => n.id === nodeId)?.name : null;

    if (accountSwr.isLoading || gamesSwr.isLoading || nodesSwr.isLoading) {
        return <div className="flex justify-center py-16 text-muted-foreground"><Loader2Icon className="size-6 animate-spin" /></div>;
    }
    if (!game) {
        const tab = new URLSearchParams(search).get('tab') === 'apps' ? 'apps' : 'games';
        return <>
            <PageHeading title="Add server" sub="Pick a game or an app. Then pick a plan." />
            <Segmented label="Add" value={tab} onChange={(t) => setLocation(t === 'apps' ? '/servers/new?tab=apps' : '/servers/new')}
                options={[{ id: 'games', label: 'Games' }, { id: 'apps', label: 'Apps' }]} />
            {tab === 'apps' ? <AppStorePicker /> : !isFull && !accountSwr.data?.canCreate ? (
                <div className="rounded-xl border bg-card p-6 text-sm">Your account can't make servers here. Ask the host.</div>
            ) : isFull && !nodes.length ? (
                <NoNodeCard onAdded={() => nodesSwr.mutate()} />
            ) : <>
                {pool && <PoolBars pool={pool} />}
                <GamePicker games={games} onPick={(g) => pick(g)} recipes={recipes} onPickRecipe={pickRecipe} />
            </>}
        </>;
    }
    return (
        <form onSubmit={create} className="flex flex-col gap-5 min-w-0">
            <button type="button" onClick={() => setGame(null)} className="self-start text-sm text-muted-foreground inline-flex gap-1.5 items-center hover:text-foreground">
                <ChevronLeftIcon className="size-4" />Add server
            </button>
            <PageHeading title={recipe?.name ?? game.name} sub={usePlans ? `${game.name} · pick a plan` : recipe ? `${game.name} · ${recipe.description}` : game.description} />
            {usePlans && (!offer ? <div className="flex justify-center py-6"><Loader2Icon className="size-5 animate-spin text-muted-foreground" /></div>
                : <PlanPicker offer={offer} gameId={game.id} period={period} setPeriod={setPeriod} choice={choice} setChoice={setChoice} />)}
            {usePlans && recipe?.plans && <p className="text-xs text-muted-foreground m-0" data-testid="recipe-plans-note">{recipe.name} is only for {offer?.plans.map((p) => p.name).concat(offer?.withRoom.map((x) => x.name) ?? []).filter((v, i, a) => a.indexOf(v) === i).join(' or ') || 'plans you can\'t pick here'}.</p>}
            <Section title="Server">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    <Field label="Name">
                        <Input aria-label="Name" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} required />
                    </Field>
                    {usePlans && offer && offer.owners.length > 1 && <Field label="Whose plans">
                        <select className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={ownerId ?? ''} onChange={(e) => { setOwnerId(e.target.value ? Number(e.target.value) : null); setChoice(null); }}>
                            {offer.owners.map((o, i) => <option key={o.id} value={i === 0 ? '' : o.id}>{i === 0 ? 'Mine' : `${o.username}'s (shared with you)`}</option>)}
                        </select>
                    </Field>}
                    {usePlans && offer && choiceNodes(offer, choice).length > 0 && <Field label="Node">
                        <select className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={nodeId} onChange={(e) => setNodeId(e.target.value ? Number(e.target.value) : '')}>
                            <option value="">Picked for you</option>
                            {choiceNodes(offer, choice).map((n) => <option key={n.id} value={n.id}>{n.name}</option>)}
                        </select>
                    </Field>}
                    {isFull && <Field label="Node">
                        <select className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={nodeId} onChange={(e) => setNodeId(e.target.value ? Number(e.target.value) : '')}>
                            <option value="">Picked for you</option>
                            {nodes.map((n) => <option key={n.id} value={n.id}>{n.local ? 'This machine' : n.name}</option>)}
                        </select>
                    </Field>}
                    {Object.keys(game.images).length > 1 && (
                        <Field label="Version / image">
                            <select className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={image} onChange={(e) => setImage(e.target.value)}>
                                {Object.entries(game.images).map(([label, img]) => <option key={img} value={img}>{label}</option>)}
                            </select>
                        </Field>
                    )}
                </div>
                <label className="flex items-center gap-2 text-sm">
                    <input type="checkbox" checked={startAfter} onChange={(e) => setStartAfter(e.target.checked)} />
                    Start it when the install finished
                </label>
            </Section>
            {recipe?.slots?.length ? (
                <RecipeFolders slots={recipe.slots} fixed={recipe.fixed ?? {}} forApp={false} isHost={isFull} who="the server" value={picks} onChange={setPicks} />
            ) : null}
            {(!usePlans || (limits && (limits.servers === null || limits.servers > 1))) && <Section title="Resources">
                {usePlans && limits && choice?.kind === 'pool' && <p className="text-xs text-muted-foreground m-0">Your pool has {limits.memory === null ? 'no limit on' : fmt(limits.memory) || '0 MB'} RAM and {limits.disk === null ? 'no limit on' : fmt(limits.disk) || '0 MB'} storage left. RAM only counts while a server runs.</p>}
                {usePlans && limits && choice?.kind !== 'pool' && <p className="text-xs text-muted-foreground m-0">The plan has {fmt(limits.memory)} RAM and {fmt(limits.disk)} storage for this server. RAM only counts while a server runs.</p>}
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    <Field label="RAM" hint={<>{capFirst(minText(game.minimums.memory, game.measured?.memory))}.</>}>
                        <SizeInput value={memory} onChange={setMemory} />
                    </Field>
                    <Field label="Storage" hint={<>{capFirst(minText(game.minimums.disk, game.measured?.disk))}.</>}>
                        <SizeInput value={disk} onChange={setDisk} />
                    </Field>
                    <Field label="CPU limit (%)" hint="100% = 1 core, 0 = no limit.">
                        <Input inputMode="numeric" value={cpu} onChange={(e) => setCpu(e.target.value.replace(/\D/g, ''))} />
                    </Field>
                </div>
            </Section>}
            {game.variables.some((v) => v.userViewable) && (
                <Section title="Game">
                    <VariableFields variables={game.variables} values={env} editableOnly={!isFull} onChange={(k, v) => setEnv((prev) => ({ ...prev, [k]: v }))} />
                </Section>
            )}
            <div className="rounded-xl border bg-card p-4 flex gap-4 items-center flex-wrap">
                {usePlans && offer ? (
                    <div className="flex-1 min-w-[220px] text-sm">
                        {choice ? <>
                            <b>{choiceName(offer, choice)}</b> · {choice.kind === 'new' ? `${num(cost)} ${offer.name} now` : choice.kind === 'free' ? 'Free' : choice.kind === 'pool' ? 'No credits' : 'Already paid'}.
                            {' '}{ownerId ? `${offer.owner.username} has` : 'You have'} {num(offer.credits.total)} {offer.name}{choice.kind === 'new' ? <>; <span>{num(Math.max(0, offer.credits.total - cost))}</span> left after</> : null}.
                        </> : 'Pick a plan above.'}
                    </div>
                ) : (
                    <div className="flex-1 min-w-[220px] text-sm">
                        <b>{name || game.name}</b> · {game.name}{nodeName ? ` on ${nodeName}` : ''} · {fmt(memory)} RAM · {fmt(disk)} storage
                    </div>
                )}
                {usePlans && short
                    ? <Link href="/account/billing" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium bg-blue-600 hover:bg-blue-500 text-white">Get more credits</Link>
                    : <Button type="submit" disabled={busy || (usePlans && !choice)}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}Make server</Button>}
            </div>
        </form>
    );
}
