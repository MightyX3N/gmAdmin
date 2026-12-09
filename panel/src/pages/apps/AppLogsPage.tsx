import { useEffect, useRef, useState } from 'react';
import { Loader2Icon, RefreshCwIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PageHeading } from '@/components/gm/bits';
import { CheckRow } from '@/pages/billing/bits';
import { useApi } from '@/pages/hosting/api';
import { can, useApp, useAppId } from './appsApi';

/** What the app's containers write (the last 300 lines of each), refreshed every few seconds */
export default function AppLogsPage() {
    const id = useAppId();
    const app = useApp(id, 30_000);
    const [live, setLive] = useState(true);
    const swr = useApi<{ log: string }>(app.data && can(app.data, 'app.logs') ? `/gmadmin/apps/${id}/logs` : null, { refreshInterval: live ? 4000 : 0 });
    const ref = useRef<HTMLPreElement>(null);
    const [stick, setStick] = useState(true);
    useEffect(() => { if (stick) ref.current?.scrollTo({ top: ref.current.scrollHeight }); }, [swr.data?.log]);
    if (!app.data) return <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    if (!can(app.data, 'app.logs')) return <p className="text-sm text-muted-foreground">You don't have permission to see this app's logs.</p>;
    return <>
        <PageHeading title="Logs" sub="What the app's containers write: the last 300 lines of each."
            actions={<Button variant="outline" onClick={() => swr.mutate()}><RefreshCwIcon className="size-4 mr-2" />Refresh</Button>} />
        <CheckRow checked={live} onChange={setLive} title="Show new lines as they come" />
        <pre
            ref={ref}
            onScroll={(e) => { const el = e.currentTarget; setStick(el.scrollHeight - el.scrollTop - el.clientHeight < 40); }}
            className="rounded-xl border bg-black/40 p-4 text-[12.5px] leading-relaxed font-mono whitespace-pre-wrap [overflow-wrap:anywhere] h-[calc(100vh-320px)] min-h-[300px] overflow-auto m-0"
        >
            {swr.data ? (swr.data.log.trim() || 'Nothing written yet.') : 'Loading…'}
        </pre>
    </>;
}
