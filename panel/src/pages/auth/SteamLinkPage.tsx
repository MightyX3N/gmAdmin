import { useEffect, useRef, useState } from 'react';
import { navigate } from 'wouter/use-browser-location';
import { Loader2Icon } from 'lucide-react';
import { api } from '@/pages/hosting/api';
import { txToast } from '@/components/TxToaster';
import { useOpenAccountModal } from '@/hooks/dialogs';
import { PageHeading } from '@/components/gm/bits';

/**
 * Steam sends the browser back here after Link Steam (Your account): gmAdmin checks it with Steam and links it
 */
export default function SteamLinkPage() {
    const started = useRef(false);
    const [error, setError] = useState('');
    const openAccount = useOpenAccountModal();
    useEffect(() => {
        if (started.current) return;
        started.current = true;
        api<{ name?: string }>('POST', '/auth/steam/link/callback', { redirectUri: window.location.href })
            .then((out) => {
                txToast.success(`Steam is linked${out.name ? ` (${out.name})` : ''}.`);
                navigate('/', { replace: true });
                openAccount();
            })
            .catch((e) => setError((e as Error).message));
    }, []);
    return <>
        <PageHeading title="Link Steam" />
        {error ? <p className="m-0 text-sm text-destructive-inline">{error}</p>
            : <div className="flex gap-2 items-center text-sm text-muted-foreground"><Loader2Icon className="size-4 animate-spin" />Checking with Steam…</div>}
    </>;
}
