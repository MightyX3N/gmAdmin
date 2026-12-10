import type { Slot } from '@/pages/hosting/RecipeFolders';
import { useEffect, useState } from "react";
import { useLocation } from "wouter";
import { CheckCircle2Icon, Loader2Icon, UserIcon, UsersIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { txToast } from "@/components/TxToaster";
import { cn } from "@/lib/utils";
import { api, formatMb, useApi } from "@/pages/hosting/api";
import { Field, SizeInput } from "@/pages/hosting/bits";
import { PageHeading } from "@/components/gm/bits";
import type { LocalNodeState, NodeInfo } from "@/pages/hosting/NodesPage";
import { AgentCard, useAgentInfo } from "@/pages/apps/AgentCard";

/** 'game': pick from the library, 'recipe:<id>': a game set up a certain way */
type Choice = 'game' | 'nothing' | `recipe:${string}`;
export type RecipeInfo = {
    id: string, name: string, description: string, author: string,
    variables: Record<string, string>,
    game: { uuid: string, name: string, file: string, id: number | null },
    /** its folders, what the host set for them, the plans it is for (null: every plan) */
    slots?: Slot[], fixed?: Record<string, 'ask' | 'own' | number>, plans?: number[] | null,
};
type Who = 'me' | 'hosting';

function OptionCard({ selected, onClick, icon, title, children, testId }: {
    selected: boolean, onClick: () => void, icon: React.ReactNode, title: string, children: React.ReactNode, testId?: string,
}) {
    return (
        <button type="button" onClick={onClick} className="text-left h-full" data-testid={testId} aria-pressed={selected}>
            <Card className={cn('p-4 h-full flex gap-3 transition-colors hover:border-accent/70', selected && 'border-accent bg-accent/5')}>
                <div className={cn('shrink-0 mt-0.5', selected ? 'text-accent' : 'text-muted-foreground')}>{icon}</div>
                <div className="grid gap-1 content-start">
                    <div className="font-semibold">{title}</div>
                    <div className="text-sm text-muted-foreground">{children}</div>
                </div>
            </Card>
        </button>
    );
}

/**
 * The first thing a new gmAdmin shows: this machine as the first node, what to run, and if others make servers here
 */
export default function WelcomePage() {
    const setLocation = useLocation()[1];
    const localSwr = useApi<LocalNodeState>('/hosting/local-node', { refreshInterval: (s) => s?.available && !s.nodeId ? 3000 : 0 });
    const nodesSwr = useApi<NodeInfo[]>('/hosting/nodes', { refreshInterval: 3000 });
    const local = localSwr.data;
    const localNode = nodesSwr.data?.find((n) => n.local);

    const [who, setWho] = useState<Who>('me');
    const [signup, setSignup] = useState(false);
    const [pool, setPool] = useState<{ memory: number | null, disk: number | null, ports: string }>({ memory: 4096, disk: 20480, ports: '2' });
    const [address, setAddress] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => { if (localNode && !address) setAddress(localNode.publicIp); }, [localNode?.publicIp]);
    const noDocker = local?.available === true && local.dockerSocket === false;

    const finish = async (choice: 'game' | 'nothing') => {
        setBusy(true);
        try {
            if (localNode && address.trim() && address.trim() !== localNode.publicIp) {
                await api('PATCH', `/hosting/nodes/${localNode.id}`, { publicIp: address.trim() });
            }
            await api('PATCH', '/hosting/settings', who === 'hosting'
                ? {
                    hostingEnabled: true,
                    allowSignup: signup,
                    defaultLimits: { memory: pool.memory, disk: pool.disk, cpu: null, ports: pool.ports.trim() === '' ? null : Number(pool.ports) },
                }
                : { hostingEnabled: false });
            await api('POST', '/gmadmin/welcome', { choice });
            setLocation(choice === 'game' ? '/servers/new' : '/');
        } catch (error) {
            txToast.error({ title: 'Could not save', msg: (error as Error).message });
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="w-full min-w-0 flex flex-col gap-5 mb-10" data-testid="welcome-page">
            <PageHeading title="Welcome to gmAdmin" sub="Two things, then you're in." />

            <section className="grid gap-3">
                <h2 className="text-base font-semibold m-0">This machine</h2>
                {noDocker ? (
                    <Card className="p-4 text-sm grid gap-2" data-testid="welcome-no-docker">
                        <div>gmAdmin runs every game server in its own Docker container, and it can't reach Docker here.</div>
                        <div>Give the gmAdmin container Docker's socket (in its compose file, under volumes):</div>
                        <pre className="font-mono text-xs bg-secondary/50 rounded p-2">- /var/run/docker.sock:/var/run/docker.sock</pre>
                        <div>The <span className="font-mono">docker-compose.yml</span> in the gmAdmin repository already has it.</div>
                    </Card>
                ) : !localNode ? (
                    <Card className="p-4 flex items-center gap-3 text-sm" data-testid="welcome-waiting">
                        <Loader2Icon className="size-5 animate-spin text-muted-foreground" />
                        Making this machine the first node: waiting for Wings to start.
                    </Card>
                ) : (
                    <Card className="p-4 grid gap-4" data-testid="welcome-node">
                        <div className="flex items-center gap-2 text-sm">
                            <CheckCircle2Icon className="size-5 text-success-inline" />
                            <span>This machine is your first node: game servers run here, each in its own container.</span>
                        </div>
                        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
                            <Field label="Address for players" hint="Your public IP, or a domain pointing here. Players join on it.">
                                <Input value={address} onChange={(e) => setAddress(e.target.value)} data-testid="welcome-address" />
                            </Field>
                            <Field label="RAM for servers"><div className="h-10 flex items-center text-sm">{formatMb(localNode.memory)}</div></Field>
                            <Field label="Storage for servers"><div className="h-10 flex items-center text-sm">{formatMb(localNode.disk)}</div></Field>
                            <Field label="Ports"><div className="h-10 flex items-center text-sm">{localNode.autoPorts ? 'Picked for each server' : `${localNode.ports.total} set`}</div></Field>
                        </div>
                        <p className="text-xs text-muted-foreground">RAM, storage and ports can be changed later on the Nodes page.</p>
                    </Card>
                )}
            </section>

            <AgentStep />

            <section className="grid gap-3">
                <h2 className="text-base font-semibold m-0">Who makes servers here?</h2>
                <div className="grid gap-3 md:grid-cols-2">
                    <OptionCard selected={who === 'me'} onClick={() => setWho('me')} icon={<UserIcon className="size-5" />} title="Just me (and admins I add)" testId="who-me">
                        Admins can get all servers or only some, each with their own permissions.
                    </OptionCard>
                    <OptionCard selected={who === 'hosting'} onClick={() => setWho('hosting')} icon={<UsersIcon className="size-5" />} title="Other people too (hosting)" testId="who-hosting">
                        Accounts make their own servers in a pool of RAM, storage and ports. Also turns on the API.
                    </OptionCard>
                </div>
                {who === 'hosting' && (
                    <Card className="p-4 grid gap-4" data-testid="welcome-hosting">
                        <label className="flex items-center gap-3 text-sm">
                            <Switch checked={signup} onCheckedChange={setSignup} aria-label="Anyone can sign up" />
                            Anyone can sign up (otherwise you add accounts in Host area → Accounts)
                        </label>
                        <div className="grid gap-4 sm:grid-cols-3">
                            <Field label="RAM per account"><SizeInput value={pool.memory} allowEmpty placeholder="No limit" onChange={(v) => setPool({ ...pool, memory: v })} /></Field>
                            <Field label="Storage per account"><SizeInput value={pool.disk} allowEmpty placeholder="No limit" onChange={(v) => setPool({ ...pool, disk: v })} /></Field>
                            <Field label="Ports per account">
                                <Input inputMode="numeric" placeholder="No limit" value={pool.ports} onChange={(e) => setPool({ ...pool, ports: e.target.value.replace(/\D/g, '') })} />
                            </Field>
                        </div>
                        <p className="text-xs text-muted-foreground">All of this can be changed later in Host area → Accounts &amp; hosting.</p>
                    </Card>
                )}
            </section>

            <div className="flex justify-end gap-2 flex-wrap">
                <Button onClick={() => finish('game')} disabled={busy || !localNode} data-testid="welcome-continue">
                    {busy && <Loader2Icon className="mr-2 size-4 animate-spin" />}Add my first server
                </Button>
                <Button variant="outline" onClick={() => finish('nothing')} disabled={busy} data-testid="welcome-home">Go to Home</Button>
            </div>
        </div>
    );
}


/** First setup: the agent (apps, network folders, playit.gg), when gmAdmin wasn't installed with the install command */
function AgentStep() {
    const swr = useAgentInfo();
    if (!swr.data || swr.data.installed) return null;
    return (
        <section className="grid gap-3" data-testid="welcome-agent">
            <h2 className="text-base font-semibold m-0">Apps and network folders</h2>
            <Card className="p-4 grid gap-3 text-sm">
                <div>gmAdmin's agent isn't on this machine yet. Apps, network folders, backups and playit.gg need it.</div>
                <AgentCard compact onInstalled={() => swr.mutate()} />
                <p className="m-0 text-xs text-muted-foreground">You can also do it later. With the install command it's already there and this part doesn't show.</p>
            </Card>
        </section>
    );
}
