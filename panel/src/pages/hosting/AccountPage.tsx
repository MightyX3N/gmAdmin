import { useState } from "react";
import { Link } from "wouter";
import { KeyRoundIcon, Loader2Icon, PlusIcon, Trash2Icon, UserIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { act, useApi, type PoolInfo } from "./api";
import { ConfirmButton, Empty, PageTitle, PoolBars } from "./bits";
import { NewKeyDialog } from "./HostingPage";

type AccountResp = {
    hosting: boolean;
    isFullAdmin?: boolean;
    canCreate?: boolean;
    pool?: { canCreate: boolean, pools: PoolInfo[] };
    apiKeys?: { id: number, identifier: string, description: string, lastUsedAt: number | null, createdAt: number }[];
};

/**
 * Your hosting account: the pool your servers use, and API keys for your servers
 */
export default function AccountPage() {
    const swr = useApi<AccountResp>('/gmadmin/account');
    const [desc, setDesc] = useState('');
    const [newKey, setNewKey] = useState<string | null>(null);
    const data = swr.data;
    if (!data) return <div className="p-8 flex justify-center"><Loader2Icon className="animate-spin" /></div>;
    if (!data.hosting) {
        return <div className="w-full px-2 md:px-0">
            <PageTitle title="Account" icon={<UserIcon />} />
            <Empty icon={<UserIcon />} title="Hosting is off">Accounts with their own servers are not used on this gmAdmin.</Empty>
        </div>;
    }
    return (
        <div className="w-full px-2 md:px-0 space-y-4 mb-10" data-testid="account-page">
            <PageTitle title="Account" icon={<UserIcon />} parentName="Servers" parentLink="/servers">
                {data.canCreate && <Button size="sm" asChild><Link href="/servers/new"><PlusIcon className="mr-2 h-4 w-4" />New server</Link></Button>}
            </PageTitle>
            {data.pool && (
                <Card className="p-5 grid gap-3">
                    <div className="font-medium flex items-center gap-2 flex-wrap"><span className="flex-1">Your pools</span><Button size="sm" variant="outline" asChild><Link href="/account/pools">Your pools</Link></Button></div>
                    {data.pool.pools.map((p) => <div key={p.id} className="grid gap-2"><div className="text-sm font-medium">{p.label}{p.node ? ` · ${p.node.name}` : ''}</div><PoolBars pool={p} /></div>)}
                    {!data.pool.pools.length && <p className="text-sm text-muted-foreground">No pools yet.</p>}
                    {!data.pool.canCreate && <p className="text-sm text-muted-foreground">Your account can't make new servers. Ask the host.</p>}
                </Card>
            )}
            <Card className="p-5 grid gap-4">
                <div>
                    <div className="font-medium flex items-center gap-2"><KeyRoundIcon className="h-4 w-4" />API keys</div>
                    <p className="text-sm text-muted-foreground">
                        For scripts that manage your servers: <span className="font-mono">{window.location.origin}/api/client</span>
                    </p>
                </div>
                <div className="flex gap-2">
                    <Input placeholder="What it's for" value={desc} onChange={(e) => setDesc(e.target.value)} />
                    <Button variant="outline" data-testid="make-key" onClick={async () => {
                        const out = await act<{ key: string }>('POST', '/gmadmin/account/api-keys', { description: desc });
                        if (out?.key) { setNewKey(out.key); setDesc(''); swr.mutate(); }
                    }}><PlusIcon className="mr-2 h-4 w-4" />Make key</Button>
                </div>
                {(data.apiKeys ?? []).map((k) => (
                    <div key={k.id} className="flex items-center gap-3 text-sm border-t pt-3">
                        <div className="grow">
                            <span className="font-mono">gmh_{k.identifier}_…</span> {k.description && <>· {k.description}</>}
                            <div className="text-xs text-muted-foreground">{k.lastUsedAt ? `last used ${new Date(k.lastUsedAt).toLocaleString()}` : 'never used'}</div>
                        </div>
                        <ConfirmButton label="Delete" size="sm" icon={<Trash2Icon className="mr-2 h-4 w-4" />} title="Delete this key?"
                            message="Anything using it stops working." onConfirm={async () => {
                                if (await act('POST', `/gmadmin/account/api-keys/${k.id}/delete`)) swr.mutate();
                            }} />
                    </div>
                ))}
            </Card>
            <NewKeyDialog keyText={newKey} onClose={() => setNewKey(null)} />
        </div>
    );
}
