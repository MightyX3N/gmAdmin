import { useMemo, useState } from "react";
import { Link, useLocation } from "wouter";
import { ArrowLeftIcon, GamepadIcon, Loader2Icon, PlusIcon, SearchIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import { act, formatMb, useApi, type Game, type Server, type User } from "../api";
import { PageTitle } from "../components/Layout";
import { Empty, Field, SizeInput } from "../components/bits";
import { useAuth } from "../main";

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

function GamePicker({ games, onPick }: { games: Game[], onPick: (g: Game) => void }) {
    const [search, setSearch] = useState('');
    const [category, setCategory] = useState('');
    const categories = useMemo(() => [...new Set(games.map((g) => g.category))].sort(), [games]);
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
            {!filtered.length ? (
                <Card><Empty icon={<GamepadIcon />} title={games.length ? 'No games match your search' : 'No games available yet'}>
                    {!games.length && 'The host hasn\'t added any games.'}
                </Empty></Card>
            ) : (
                <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
                    {filtered.map((g) => (
                        <button key={g.id} onClick={() => onPick(g)} className="text-left">
                            <Card className="p-4 h-full hover:border-accent transition-colors flex flex-col gap-1.5">
                                <div className="flex items-start justify-between gap-2">
                                    <span className="font-semibold">{g.name}</span>
                                    <span className="text-xs text-muted-foreground shrink-0">{g.category}</span>
                                </div>
                                <p className="text-sm text-muted-foreground line-clamp-2">{g.description || 'No description.'}</p>
                                <div className="text-xs text-muted-foreground mt-auto pt-1">
                                    Needs at least {formatMb(g.minimums.memory)} RAM · {formatMb(g.minimums.disk)} storage
                                </div>
                            </Card>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}

export default function NewServerPage() {
    const { user } = useAuth();
    const [, navigate] = useLocation();
    const gamesSwr = useApi<Game[]>('/api/client/games');
    const meSwr = useApi<{ user: User }>('/api/client/me');
    const usersSwr = useApi<User[]>(user?.isAdmin ? '/api/admin/users' : null);
    const [game, setGame] = useState<Game | null>(null);
    const [name, setName] = useState('');
    const [memory, setMemory] = useState<number | null>(0);
    const [disk, setDisk] = useState<number | null>(0);
    const [cpu, setCpu] = useState('0');
    const [image, setImage] = useState('');
    const [env, setEnv] = useState<Record<string, string>>({});
    const [ownerId, setOwnerId] = useState<number>(user!.id);
    const [busy, setBusy] = useState(false);

    const owner = usersSwr.data?.find((u) => u.id === ownerId) ?? meSwr.data?.user ?? user!;
    const pool = owner.pool;
    const freeDisk = pool.limits.disk === null ? null : Math.max(0, pool.limits.disk - pool.used.disk);

    const pick = (g: Game) => {
        setGame(g);
        setName(`My ${g.name} server`.slice(0, 64));
        //start at the game's minimum, or more if the pool allows it
        setMemory(g.minimums.memory);
        setDisk(Math.max(g.minimums.disk, Math.min(10240, freeDisk ?? 10240)));
        setCpu(pool.limits.cpu !== null ? String(Math.max(g.minimums.cpu, Math.min(100, pool.limits.cpu))) : '0');
        setImage(Object.values(g.images)[0] ?? '');
        setEnv(Object.fromEntries(g.variables.map((v) => [v.env, v.default])));
    };

    const create = async (e: React.FormEvent) => {
        e.preventDefault();
        if (!game) return;
        setBusy(true);
        const body = { name, gameId: game.id, memory, disk, cpu: Number(cpu) || 0, image, environment: env };
        const server = user?.isAdmin && ownerId !== user.id
            ? await act<Server>('POST', '/api/admin/servers', { ...body, userId: ownerId }, 'Server created, it is installing now.')
            : await act<Server>('POST', '/api/client/servers', body, 'Server created, it is installing now.');
        setBusy(false);
        if (server) navigate(`/servers/${server.id}`);
    };

    return (
        <div className="max-w-6xl">
            <PageTitle title="New server" icon={<PlusIcon />}>
                <Button variant="ghost" asChild><Link href="/"><ArrowLeftIcon className="size-4 mr-1" /> Back</Link></Button>
            </PageTitle>
            {gamesSwr.isLoading ? (
                <div className="flex justify-center py-16 text-muted-foreground"><Loader2Icon className="size-6 animate-spin" /></div>
            ) : !game ? (
                <GamePicker games={gamesSwr.data ?? []} onPick={pick} />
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

                    <Card className="p-5 grid gap-5">
                        <div className="grid gap-4 sm:grid-cols-2">
                            <Field label="Server name">
                                <Input value={name} maxLength={64} onChange={(e) => setName(e.target.value)} required />
                            </Field>
                            {user?.isAdmin && (
                                <Field label="Account" hint="Whose pool the server uses.">
                                    <select
                                        className="h-10 rounded-md border border-input bg-background px-3 text-sm"
                                        value={ownerId}
                                        onChange={(e) => setOwnerId(Number(e.target.value))}
                                    >
                                        {(usersSwr.data ?? [user]).map((u) => <option key={u.id} value={u.id}>{u.username}</option>)}
                                    </select>
                                </Field>
                            )}
                        </div>
                        <div className="grid gap-4 sm:grid-cols-3">
                            <Field label="RAM" hint={<>At least {formatMb(game.minimums.memory)}. Your pool: {formatMb(pool.limits.memory)} (only running servers count).</>}>
                                <SizeInput value={memory} onChange={setMemory} />
                            </Field>
                            <Field label="Storage" hint={<>At least {formatMb(game.minimums.disk)}. Free in your pool: {freeDisk === null ? 'unlimited' : formatMb(freeDisk)}.</>}>
                                <SizeInput value={disk} onChange={setDisk} />
                            </Field>
                            <Field label="CPU limit (%)" hint={pool.limits.cpu !== null ? `100% = 1 core. Your pool: ${pool.limits.cpu}%.` : '100% = 1 core, 0 = no limit.'}>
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
                    </Card>

                    {game.variables.some((v) => v.userViewable) && (
                        <Card className="p-5 grid gap-4">
                            <h2 className="font-semibold">Game settings</h2>
                            <VariableFields
                                variables={game.variables}
                                values={env}
                                editableOnly={!user?.isAdmin}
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
