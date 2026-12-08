import { useEffect, useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { ArrowLeftIcon, BookOpenIcon, GamepadIcon, Loader2Icon, PlusIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { act, formatMb, minText, startSize, useApi, type Game, type PoolInfo, type Server, type User } from "./api";
const capFirst = (t: string) => t.charAt(0).toUpperCase() + t.slice(1);
import { Empty, Field, SizeInput, PageTitle, PoolBars } from "./bits";
import { switchServer } from "@/lib/currentServer";
import { LocalNodeDialog, type LocalNodeState } from "./NodesPage";
import type { RecipeInfo } from "@/pages/gmadmin/WelcomePage";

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
        <div className="grid gap-4 sm:grid-cols-2">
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
    const badge = gameBadge(g.name);
    return (
        <button onClick={() => onPick(g)} className="text-left" data-game={g.name}>
            <Card className="p-4 h-full hover:border-accent transition-colors flex flex-col gap-1.5">
                <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold">{g.name}</span>
                    <span className="text-xs text-muted-foreground shrink-0">{g.category}</span>
                </div>
                {badge && <span className="self-start rounded-sm bg-accent/15 text-accent text-xs font-medium px-1.5 py-0.5" title={badge.title}>{badge.text}</span>}
                <p className="text-sm text-muted-foreground line-clamp-2">{g.description || 'No description.'}</p>
                <div className="text-xs text-muted-foreground mt-auto pt-1">
                    RAM: {minText(g.minimums.memory, g.measured?.memory)} · Storage: {minText(g.minimums.disk, g.measured?.disk)}
                </div>
            </Card>
        </button>
    );
}

function RecipeCard({ r, onPick }: { r: RecipeInfo, onPick: (r: RecipeInfo) => void }) {
    return (
        <button type="button" onClick={() => onPick(r)} className="text-left" data-recipe={r.id}>
            <Card className="p-4 h-full hover:border-accent transition-colors flex flex-col gap-1.5">
                <div className="flex items-start justify-between gap-2">
                    <span className="font-semibold flex items-center gap-2"><BookOpenIcon className="size-4 text-muted-foreground" />{r.name}</span>
                    <span className="text-xs text-muted-foreground shrink-0">{r.game.name}</span>
                </div>
                <p className="text-sm text-muted-foreground line-clamp-2">{r.description}</p>
            </Card>
        </button>
    );
}

function GamePicker({ games, onPick, recipes, onPickRecipe }: {
    games: PickableGame[], onPick: (g: PickableGame) => void, recipes: RecipeInfo[], onPickRecipe: (r: RecipeInfo) => void,
}) {
    const [search, setSearch] = useState('');
    const [category, setCategory] = useState('');
    const categories = useMemo(() => [...new Set(games.map((g) => g.category))].sort(), [games]);
    const popular = POPULAR.map((re) => games.find((g) => re.test(g.name.trim()))).filter((g): g is PickableGame => !!g);
    const filtered = games.filter((g) => {
        if (category && g.category !== category) return false;
        const t = search.trim().toLowerCase();
        return !t || g.name.toLowerCase().includes(t) || g.description.toLowerCase().includes(t);
    });
    return (
        <div className="grid gap-4">
            <div className="flex flex-wrap items-center gap-2">
                <div className="relative grow basis-64 max-w-xl">
                    <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                    <Input autoFocus className="pl-8" placeholder="Search games" value={search} onChange={(e) => setSearch(e.target.value)} />
                </div>
                {categories.length > 1 && ['', ...categories].map((c) => (
                    <Button key={c || 'all'} size="sm" variant={category === c ? 'default' : 'outline'} onClick={() => setCategory(c)}>
                        {c || 'All'}
                    </Button>
                ))}
            </div>
            {!search.trim() && !category && recipes.length > 0 && (
                <div className="grid gap-2" data-testid="recipes">
                    <div className="text-sm font-medium">Ready-made</div>
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                        {recipes.map((r) => <RecipeCard key={r.id} r={r} onPick={onPickRecipe} />)}
                    </div>
                </div>
            )}
            {!search.trim() && !category && popular.length > 0 && (
                <div className="grid gap-2" data-testid="popular-games">
                    <div className="text-sm font-medium">Popular</div>
                    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                        {popular.map((g) => <GameCard key={`p-${g.uuid}`} g={g} onPick={onPick} />)}
                    </div>
                    <div className="text-sm font-medium mt-2">All games</div>
                </div>
            )}
            {!filtered.length ? (
                <Card><Empty icon={<GamepadIcon />} title={games.length ? 'No games match your search' : 'No games available yet'}>
                    {!games.length && 'The host hasn\'t added any games.'}
                </Empty></Card>
            ) : (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {filtered.map((g) => <GameCard key={g.uuid} g={g} onPick={onPick} />)}
                </div>
            )}
        </div>
    );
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
};

export default function NewServerPage() {
    //full admins pick from the whole library and the node; accounts (hosting) from the enabled games, in their pool
    const accountSwr = useApi<AccountResp>('/gmadmin/account');
    const isFull = !!accountSwr.data?.isFullAdmin;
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
    const pool = !isFull ? accountSwr.data?.pool : undefined;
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
    const [recipe, setRecipe] = useState<RecipeInfo | null>(null);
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

    const create = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!game) return;
        setBusy(true);
        const out = await act<{ id: string }>('POST', '/gmadmin/servers/add', {
            where: 'node', name, gameId: game.id, memory, disk, cpu: Number(cpu) || 0, image,
            environment: env, nodeId: nodeId || undefined, startOnCompletion: startAfter, recipe: recipe?.id,
        }, 'Server created, it is installing now.');
        setBusy(false);
        //open the new server: its console shows the install
        if (out?.id) switchServer(out.id, '/server/console');
    };

    return (
        <div className="w-full px-2 md:px-0 mb-10">
            <PageTitle title="New server on a node" icon={<PlusIcon />} parentName="Servers" parentLink="/servers" />
            {accountSwr.isLoading || gamesSwr.isLoading || nodesSwr.isLoading ? (
                <div className="flex justify-center py-16 text-muted-foreground"><Loader2Icon className="size-6 animate-spin" /></div>
            ) : !isFull && !accountSwr.data?.canCreate ? (
                <Card className="p-6 text-sm">Your account can't make servers here. Ask the host.</Card>
            ) : isFull && !nodes.length ? (
                <NoNodeCard onAdded={() => nodesSwr.mutate()} />
            ) : !game ? (
                <div className="grid gap-4">
                    {pool && <PoolBars pool={pool} />}
                    <GamePicker games={games} onPick={(g) => pick(g)} recipes={recipes} onPickRecipe={pickRecipe} />
                </div>
            ) : (
                <form onSubmit={create} className="grid gap-5">
                    <Card className="p-4 flex flex-wrap items-center gap-3">
                        <GamepadIcon className="size-5 text-muted-foreground" />
                        <div className="grow min-w-0">
                            <div className="font-semibold">{game.name}</div>
                            <div className="text-sm text-muted-foreground line-clamp-1">{game.description}</div>
                        </div>
                        <Button type="button" variant="outline" size="sm" onClick={() => setGame(null)}>Change game</Button>
                    </Card>

                    {gameRecipes.length > 0 && (
                        <Card className="p-5 grid gap-2">
                            <Field label="Recipe" hint={recipe ? recipe.description : 'The game as it comes. A recipe sets it up a certain way (gamemode, content, files).'}>
                                <select
                                    className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                                    value={recipe?.id ?? ''}
                                    data-testid="recipe-select"
                                    onChange={(e) => {
                                        const r = gameRecipes.find((x) => x.id === e.target.value) ?? null;
                                        setRecipe(r);
                                        setEnv(envFor(game, r));
                                    }}
                                >
                                    <option value="">None</option>
                                    {gameRecipes.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
                                </select>
                            </Field>
                        </Card>
                    )}

                    <Card className="p-5 grid gap-5">
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Field label="Server name">
                                <Input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} required />
                            </Field>
                            {isFull && <Field label="Node" hint="The machine it runs on. Automatic picks the one with the most room.">
                                <select
                                    className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                                    value={nodeId}
                                    onChange={(e) => setNodeId(e.target.value ? Number(e.target.value) : '')}
                                >
                                    <option value="">Automatic</option>
                                    {nodes.map((n) => <option key={n.id} value={n.id}>{n.name}{n.local ? ' (this machine)' : ''}</option>)}
                                </select>
                            </Field>}
                        </div>
                        <div className="grid gap-4 sm:grid-cols-3">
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
                        {Object.keys(game.images).length > 1 && (
                            <Field label="Version / image">
                                <select
                                    className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                                    value={image}
                                    onChange={(e) => setImage(e.target.value)}
                                >
                                    {Object.entries(game.images).map(([label, img]) => <option key={img} value={img}>{label}</option>)}
                                </select>
                            </Field>
                        )}
                        <label className="flex items-center gap-2 text-sm">
                            <input type="checkbox" checked={startAfter} onChange={(e) => setStartAfter(e.target.checked)} />
                            Start it when the install finished
                        </label>
                    </Card>

                    {game.variables.some((v) => v.userViewable) && (
                        <Card className="p-5 grid gap-4">
                            <h2 className="font-semibold">Game settings</h2>
                            <VariableFields
                                variables={game.variables}
                                values={env}
                                editableOnly={false}
                                onChange={(k, v) => setEnv((prev) => ({ ...prev, [k]: v }))}
                            />
                        </Card>
                    )}

                    <div className={cn("flex justify-end gap-2")}>
                        <Button type="button" variant="outline" onClick={() => setGame(null)}>Back</Button>
                        <Button type="submit" disabled={busy}>
                            {busy && <Loader2Icon className="size-4 mr-2 animate-spin" />} Create server
                        </Button>
                    </div>
                </form>
            )}
        </div>
    );
}
