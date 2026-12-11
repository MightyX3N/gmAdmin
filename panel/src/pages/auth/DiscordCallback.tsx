import { goBack } from './Login';
import { useEffect, useRef, useState } from 'react';
import { useAuth } from '@/hooks/auth';
import { fetchWithTimeout } from '@/hooks/fetch';
import GenericSpinner from '@/components/GenericSpinner';
import { AuthError, processFetchError } from './errors';
import type { ApiOauthCallbackErrorResp } from '@shared/authApiTypes';

/**
 * Where Discord sends the browser back: logs in with Discord, or finishes linking it to the account that is logged in
 */
export default function DiscordCallback() {
    const started = useRef(false);
    const { authData, setAuthData } = useAuth();
    const [error, setError] = useState<ApiOauthCallbackErrorResp | null>(null);
    const [linked, setLinked] = useState<string | null>(null);

    useEffect(() => {
        if (started.current) return;
        started.current = true;
        (async () => {
            try {
                const data = await fetchWithTimeout<any>('/auth/discord/callback', { method: 'POST', body: { redirectUri: window.location.href } });
                if (data?.errorTitle) setError(data);
                else if (data?.linked) setLinked(data.discord);
                else if (!goBack()) { window.history.replaceState(null, '', '/'); setAuthData(data); }
            } catch (e) {
                setError(processFetchError(e));
            }
        })();
    }, []);

    if (error) return <AuthError error={error} />;
    if (linked) {
        return (
            <div className="flex flex-col gap-3 py-6 items-start">
                <h1 className="m-0 text-[22px] font-bold">Discord linked</h1>
                <p className="m-0 text-sm text-muted-foreground">Your account is linked to the Discord {linked}.</p>
                <a href="/" className="text-sm underline">Back to gmAdmin</a>
            </div>
        );
    }
    return <GenericSpinner msg={authData ? 'Linking Discord...' : 'Logging in...'} />;
}
