import { useEffect, useMemo, useState } from "react";
import { Link, useLocation, useSearch } from "wouter";
import { ArrowLeftIcon, BookOpenIcon, ChevronLeftIcon, GamepadIcon, Loader2Icon, PlusIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { act, formatMb, minText, startSize, useApi, type Game, type Server, type User } from "./api";
const capFirst = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
import { Empty, Field, SizeInput, PageTitle } from "./bits";
import { PageHeading, Section, Segmented } from "@/components/gm/bits";
import AppStorePicker from "@/pages/apps/AppStorePicker";
import { switchServer } from "@/lib/currentServer";
import { LocalNodeDialog, type LocalNodeState } from "./NodesPage";
import HostHelpers, { type Helper } from "@/pages/host/HostHelpers";
import type { RecipeInfo } from "@/pages/gmadmin/WelcomePage";
import { WherePicker, type PlansResp, type Where } from "@/pages/pools/WherePicker";
import { RecipeFolders, type SlotPick } from "./RecipeFolders";
import PoolRecipePicker from "@/pages/pools/PoolRecipePicker";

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
    //the pools it can go in (each on a node, with its free ports): the account's own, or of someone who shares "make
    //new servers" with it; the host's own servers: a node and its free ports
    const [ownerId, setOwnerId] = useState<number | null>(null);
    const plansSwr = useApi<PlansResp>(accountSwr.data ? `/gmadmin/plans${ownerId ? `?owner=${ownerId}` : ''}` : null, { keepPreviousData: true });
    const plans = plansSwr.data;
    //Add a host server (Host area → Host servers): no pool, any node, people who can help with it
    const hostMode = isFull && new URLSearchParams(search).get('host') === '1';
    const [helpers, setHelpers] = useState<Helper[]>([]);
    const [where, setWhere] = useState<Where>({ poolId: null, port: '', nodeId: null });
    const pickedPool = plans?.pools.find((p) => p.id === where.poolId) ?? null;
    //the host's own servers and the host account's: on a node, no pool (unless the host picks one of its pools)
    const noPool = hostMode || (isFull && !pickedPool);
    const [recipe, setRecipe] = useState<RecipeInfo | null>(null);
    const [picks, setPicks] = useState<Record<string, SlotPick>>({});
    const [game, setGame] = useState<Game | null>(null);
    const [name, setName] = useState('');
    const [memory, setMemory] = useState<number | null>(0);
    const [disk, setDisk] = useState<number | null>(0);
    const [cpu, setCpu] = useState('0');
    const [image, setImage] = useState('');
    const [startAfter, setStartAfter] = useState(true);
    const [env, setEnv] = useState<Record<string, string>>({});
    const [busy, setBusy] = useState(false);
    const recipes = useApi<RecipeInfo[]>('/gmadmin/recipes').data ?? [];
    const nodes = (nodesSwr.data ?? []).filter((n) => n.acceptsNew);
    const nodeId = noPool ? where.nodeId ?? '' : '';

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
    //what is left of the pool (RAM only counts while a server runs)
    const left = (k: 'memory' | 'disk') => pickedPool && pickedPool.size[k] !== null ? Math.max(0, pickedPool.size[k]! - pickedPool.used[k]) : null;
    const leftWhere = pickedPool ? `in ${pickedPool.label}` : '';

    const create = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!game) return;
        setBusy(true);
        const out = await act<{ id: string }>('POST', '/gmadmin/servers/add', {
            where: 'node', name, gameId: game.id, memory, disk, cpu: Number(cpu) || 0, image,
            environment: env, nodeId: noPool ? where.nodeId || undefined : undefined, startOnCompletion: startAfter, recipe: recipe?.id,
            ownerId: ownerId ?? undefined, poolId: !hostMode && pickedPool ? pickedPool.id : undefined,
            ports: where.port && where.port !== 'own' ? [Number(where.port)] : undefined, ownIp: where.port === 'own' || undefined,
            hostOwned: hostMode || undefined, helpers: hostMode ? helpers : undefined,
            folders: recipe?.slots?.length ? picks : undefined,
        }, 'Server created, it is installing now.');
        setBusy(false);
        //open the new server: its console shows the install
        if (out?.id) switchServer(out.id, '/server/console');
    };

    const fmt = (mb: number | null) => mb ? (mb >= 1024 ? `${+(mb / 1024).toFixed(1)} GB` : `${mb} MB`) : mb === 0 ? '0 MB' : 'no limit';
    const nodeName = pickedPool ? pickedPool.node?.name : nodeId ? nodes.find((n) => n.id === nodeId)?.name : null;

    if (accountSwr.isLoading || gamesSwr.isLoading || nodesSwr.isLoading) {
        return <div className="flex justify-center py-16 text-muted-foreground"><Loader2Icon className="size-6 animate-spin" /></div>;
    }
    if (!game) {
        const t0 = new URLSearchParams(search).get('tab');
        const tab = t0 === 'apps' ? 'apps' : t0 === 'recipes' && !hostMode ? 'recipes' : 'games';
        return <>
            {hostMode && <Link href="/host/servers" className="self-start text-sm text-muted-foreground inline-flex gap-1.5 items-center hover:text-foreground"><ChevronLeftIcon className="size-4" />Host servers</Link>}
            <PageHeading title={hostMode ? 'Add a host server' : 'Add server'} sub={hostMode ? 'Games, apps and recipes, the same as Add server. No pool: you set the size.' : 'Pick a game or an app.'} />
            {!isFull && plans && !plans.pools.length && (
                <div className="rounded-xl border bg-card p-4 flex gap-3 items-center flex-wrap" data-testid="no-pool">
                    <span className="text-sm flex-1 min-w-[220px]"><b>You don't have a pool yet.</b> Servers and apps are made in a pool{plans.shop ? ': pick one in the shop.' : '. Ask the host for one.'}</span>
                    {plans.shop && <Button asChild><Link href="/shop">Open the shop</Link></Button>}
                </div>
            )}
            <Segmented label="Add" value={tab} onChange={(t) => setLocation(`/servers/new${t === 'apps' ? '?tab=apps' : t === 'recipes' ? '?tab=recipes' : ''}${hostMode ? `${t === 'games' ? '?' : '&'}host=1` : ''}`)}
                options={[{ id: 'games', label: 'Games' }, { id: 'apps', label: 'Apps' }, ...(!hostMode ? [{ id: 'recipes' as const, label: 'From a recipe' }] : [])]} />
            {tab === 'apps' ? <AppStorePicker host={hostMode} /> : tab === 'recipes' ? <PoolRecipePicker /> : !isFull && !accountSwr.data?.canCreate ? (
                <div className="rounded-xl border bg-card p-6 text-sm">Your account can't make servers here. Ask the host.</div>
            ) : isFull && !nodes.length ? (
                <NoNodeCard onAdded={() => nodesSwr.mutate()} />
            ) : <>
                <GamePicker games={games} onPick={(g) => pick(g)} recipes={recipes} onPickRecipe={pickRecipe} />
            </>}
        </>;
    }
    return (
        <form onSubmit={create} className="flex flex-col gap-5 min-w-0">
            <button type="button" onClick={() => setGame(null)} className="self-start text-sm text-muted-foreground inline-flex gap-1.5 items-center hover:text-foreground">
                <ChevronLeftIcon className="size-4" />{hostMode ? 'Add a host server' : 'Add server'}
            </button>
            <PageHeading title={recipe?.name ?? game.name} sub={recipe ? `${game.name} · ${recipe.description}` : game.description} />
            <Section title="Server">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    <Field label="Name">
                        <Input aria-label="Name" value={name} maxLength={64} onChange={(e) => setName(e.target.value)} required />
                    </Field>
                    {plans && plans.owners.length > 1 && <Field label="Whose pool">
                        <select className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={ownerId ?? ''} onChange={(e) => setOwnerId(e.target.value ? Number(e.target.value) : null)}>
                            {plans.owners.map((o, i) => <option key={o.id} value={i === 0 ? '' : o.id}>{i === 0 ? 'Mine' : `${o.username}'s (shared with you)`}</option>)}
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
            {plans && <WherePicker plans={plans} game={game} hostMode={hostMode} isFull={isFull} value={where} onChange={setWhere} />}
            <Section title="Resources">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))]">
                    <Field label="RAM" hint={<>{left('memory') !== null && <>{fmt(left('memory'))} left {leftWhere}. </>}{capFirst(minText(game.minimums.memory, game.measured?.memory))}.</>}>
                        <SizeInput value={memory} onChange={setMemory} />
                    </Field>
                    <Field label="Storage" hint={<>{left('disk') !== null && <>{fmt(left('disk'))} left. </>}{capFirst(minText(game.minimums.disk, game.measured?.disk))}.</>}>
                        <SizeInput value={disk} onChange={setDisk} />
                    </Field>
                    <Field label="CPU limit (%)" hint="100% = 1 core, 0 = no limit.">
                        <Input inputMode="numeric" value={cpu} onChange={(e) => setCpu(e.target.value.replace(/\D/g, ''))} />
                    </Field>
                </div>
                {pickedPool?.endsAt && <p className="text-xs text-muted-foreground m-0">Made in "{pickedPool.label}": deleted when the pool ends ({new Date(pickedPool.endsAt).toLocaleDateString()}).</p>}
            </Section>
            {hostMode && <HostHelpers value={helpers} onChange={setHelpers} />}
            {game.variables.some((v) => v.userViewable) && (
                <Section title="Game">
                    <VariableFields variables={game.variables} values={env} editableOnly={!isFull} onChange={(k, v) => setEnv((prev) => ({ ...prev, [k]: v }))} />
                </Section>
            )}
            <div className="rounded-xl border bg-card p-4 flex gap-4 items-center flex-wrap">
                {(
                    <div className="flex-1 min-w-[220px] text-sm">
                        <b>{name || game.name}</b> · {game.name}{nodeName ? ` on ${nodeName}` : ''} · {fmt(memory)} RAM · {fmt(disk)} storage
                    </div>
                )}
                <Button type="submit" disabled={busy || (!noPool && !pickedPool)} className={hostMode ? 'bg-amber-500 hover:bg-amber-400 text-amber-950' : ''}>{busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}{hostMode ? 'Make host server' : 'Make server'}</Button>
            </div>
        </form>
    );
}
