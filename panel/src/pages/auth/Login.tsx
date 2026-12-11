import { useEffect, useState } from 'react';
import { Loader2Icon } from 'lucide-react';
import { useLocation } from 'wouter';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/hooks/auth';
import { fetchWithTimeout } from '@/hooks/fetch';
import { LocalStorageKey } from '@/lib/localStorage';
import type { ApiOauthRedirectResp, ApiVerifyPasswordReq, ApiVerifyPasswordResp } from '@shared/authApiTypes';
import { processFetchError } from './errors';

export enum LogoutReasonHash {
    NONE = '',
    LOGOUT = '#logout',
    EXPIRED = '#expired',
    UPDATED = '#updated',
    MASTER_ALREADY_SET = '#master_already_set',
    SHUTDOWN = '#shutdown',
}

type SetupInfo = { needed: boolean, open: boolean, msLeft: number, steam: boolean, discord?: boolean };

const fieldCls = 'flex flex-col gap-1.5';

/** First visit: the owner account, made with a name and a password (no PIN), in the first 15 minutes */
function Setup({ info }: { info: SetupInfo }) {
    const { setAuthData } = useAuth();
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [again, setAgain] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const minutes = Math.max(1, Math.ceil(info.msLeft / 60_000));

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        if (password !== again) return setError('The two passwords aren\'t the same.');
        setBusy(true);
        try {
            const data = await fetchWithTimeout<any>('/auth/setup', { method: 'POST', body: { username, password } });
            if (data?.error) setError(data.error === 'master_already_set' ? 'The owner account was already made. Log in instead.' : data.error);
            else {
                setAuthData(data);
                window.location.href = '/welcome';
            }
        } catch (error) {
            const { errorTitle, errorMessage } = processFetchError(error);
            setError(`${errorTitle}: ${errorMessage}`);
        } finally {
            setBusy(false);
        }
    };

    if (!info.open) {
        return <div className="flex flex-col gap-3">
            <h1 className="m-0 text-[22px] font-bold">Make the owner account</h1>
            <p className="m-0 text-sm">The 15 minutes after gmAdmin started for the first time are over, so the owner account can't be made now.</p>
            <p className="m-0 text-sm text-muted-foreground">Restart gmAdmin (for Docker: <span className="font-mono">docker restart gmadmin</span>) and open this page again within 15 minutes.</p>
        </div>;
    }
    return (
        <form className="flex flex-col gap-3.5" onSubmit={submit}>
            <h1 className="m-0 text-[22px] font-bold">Make the owner account</h1>
            <p className="m-0 text-sm text-muted-foreground">This is a new gmAdmin. The account you make now is the host: it can do everything.</p>
            <div className={fieldCls}><Label htmlFor="setup-name">Name</Label><Input id="setup-name" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required /></div>
            <div className={fieldCls}><Label htmlFor="setup-pass">Password</Label><Input id="setup-pass" type="password" autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} required /></div>
            <div className={fieldCls}><Label htmlFor="setup-again">Password again</Label><Input id="setup-again" type="password" autoComplete="new-password" value={again} onChange={(e) => setAgain(e.target.value)} required /></div>
            {error && <p className="m-0 text-sm text-destructive-inline whitespace-pre-wrap">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy}>{busy ? <Loader2Icon className="size-4 animate-spin" /> : 'Make account'}</Button>
            <p className="m-0 text-xs text-muted-foreground">Only possible in the first 15 minutes after gmAdmin starts for the first time ({minutes} min left). After that, restart gmAdmin to get another 15 minutes.</p>
        </form>
    );
}

/**
 * Log in with a name and password; Steam too when the host turned it on.
 * A new gmAdmin without any account shows the owner account setup here instead.
 */
/** Signing in to another site with gmAdmin (/oidc/…): back there after logging in */
export const goBack = () => {
    const r = new URLSearchParams(window.location.search).get('r') ?? sessionStorage.getItem('gmReturn');
    sessionStorage.removeItem('gmReturn');
    if (r && r.startsWith('/oidc/')) {
        window.location.href = r;
        return true;
    }
    return false;
};

export default function Login() {
    const { setAuthData } = useAuth();
    const setLocation = useLocation()[1];
    const [info, setInfo] = useState<SetupInfo | null>(null);
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [signupAllowed, setSignupAllowed] = useState(false);

    useEffect(() => {
        const r = new URLSearchParams(window.location.search).get('r');
        if (r?.startsWith('/oidc/')) sessionStorage.setItem('gmReturn', r);
        fetch('/auth/setup').then((r) => r.json()).then(setInfo).catch(() => setInfo({ needed: false, open: false, msLeft: 0, steam: false, discord: false }));
        fetch('/auth/signup').then((r) => r.json()).then((d) => setSignupAllowed(!!d?.allowed)).catch(() => { });
        //dev: prefilled name and password
        try {
            const raw = localStorage.getItem(LocalStorageKey.AuthCredsAutofill);
            if (raw) {
                const [u, p] = JSON.parse(raw);
                setUsername(u ?? '');
                setPassword(p ?? '');
            }
        } catch { }
    }, []);

    const fail = (e: unknown) => {
        const { errorTitle, errorMessage } = processFetchError(e);
        setError(`${errorTitle}: ${errorMessage}`);
    };
    const onErrorResponse = (code: string) => {
        if (code === 'no_admins_setup') {
            fetch('/auth/setup').then((r) => r.json()).then(setInfo).catch(() => { });
        } else if (code === 'refreshToUpdate') {
            window.location.href = `/login${LogoutReasonHash.UPDATED}`;
            window.location.reload();
        } else {
            setError(code);
        }
    };

    const login = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        setBusy(true);
        try {
            const data = await fetchWithTimeout<ApiVerifyPasswordResp, ApiVerifyPasswordReq>(
                `/auth/password?uiVersion=${encodeURIComponent(window.txConsts.txaVersion)}`,
                { method: 'POST', body: { username, password } },
            );
            if ('error' in data) onErrorResponse(data.error);
            else if (!goBack()) setAuthData(data);
        } catch (error) {
            fail(error);
        } finally {
            setBusy(false);
        }
    };
    const steam = async () => {
        setError('');
        setBusy(true);
        try {
            const data = await fetchWithTimeout<ApiOauthRedirectResp>(`/auth/cfxre/redirect?origin=${encodeURIComponent(window.location.origin)}`);
            if ('error' in data) {
                onErrorResponse(data.error);
                setBusy(false);
            } else {
                window.location.href = data.authUrl;
            }
        } catch (error) {
            fail(error);
            setBusy(false);
        }
    };

    const discord = async () => {
        setError('');
        setBusy(true);
        try {
            const data = await fetchWithTimeout<{ authUrl?: string, error?: string }>(`/auth/discord/redirect?origin=${encodeURIComponent(window.location.origin)}`);
            if (data.authUrl) window.location.href = data.authUrl;
            else { setError(data.error ?? 'Could not log in with Discord.'); setBusy(false); }
        } catch (error) {
            fail(error);
            setBusy(false);
        }
    };

    const hash = window.location.hash;
    const notice = hash === LogoutReasonHash.EXPIRED ? 'Your session expired. Log in again.'
        : hash === LogoutReasonHash.UPDATED ? 'gmAdmin was updated. Log in again.'
            : hash === LogoutReasonHash.SHUTDOWN ? 'gmAdmin was shut down.'
                : hash === LogoutReasonHash.LOGOUT ? 'You logged out.' : '';

    if (!info) return <div className="flex justify-center py-10"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;
    if (info.needed) return <Setup info={info} />;
    return (
        <form className="flex flex-col gap-3.5" onSubmit={login}>
            <h1 className="m-0 text-[22px] font-bold">Log in</h1>
            {notice && <p className="m-0 text-sm text-muted-foreground">{notice}</p>}
            <div className={fieldCls}><Label htmlFor="frm-login">Name</Label><Input id="frm-login" autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} autoFocus /></div>
            <div className={fieldCls}><Label htmlFor="frm-password">Password</Label><Input id="frm-password" type="password" autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} /></div>
            {error && <p className="m-0 text-sm text-destructive-inline whitespace-pre-wrap">{error}</p>}
            <Button type="submit" className="w-full" disabled={busy}>{busy ? <Loader2Icon className="size-4 animate-spin" /> : 'Log in'}</Button>
            {(info.steam || info.discord) && <div className="text-xs text-muted-foreground text-center">or</div>}
            {info.steam && <Button type="button" variant="outline" className="w-full" disabled={busy} onClick={steam}>Log in with Steam</Button>}
            {info.discord && <Button type="button" variant="outline" className="w-full" disabled={busy} onClick={discord}>Log in with Discord</Button>}
            {signupAllowed && (
                <p className="m-0 text-sm text-center text-muted-foreground">
                    No account? <a href="/signup" onClick={(e) => { e.preventDefault(); setLocation('/signup'); }} className="text-foreground underline">Sign up</a>
                </p>
            )}
        </form>
    );
}
