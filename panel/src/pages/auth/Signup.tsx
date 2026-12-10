import { useEffect, useState } from 'react';
import { Button } from "@/components/ui/button";
import { CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Loader2, UserPlusIcon } from "lucide-react";
import { useLocation } from "wouter";
import { useAuth } from '@/hooks/auth';

/**
 * Making your own account (only when the host turned on hosting with sign up)
 */
export default function Signup() {
    const { setAuthData } = useAuth();
    const setLocation = useLocation()[1];
    const [username, setUsername] = useState('');
    const [password, setPassword] = useState('');
    const [password2, setPassword2] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);
    const [steamOn, setSteamOn] = useState(false);
    useEffect(() => { fetch('/auth/signup').then((r) => r.json()).then((d) => setSteamOn(!!d?.steam)).catch(() => { }); }, []);
    //Steam signs in once; gmAdmin makes the account from it (its name, picture and link) and logs you in
    const steam = async () => {
        setBusy(true);
        setError('');
        try {
            const data = await (await fetch(`/auth/cfxre/redirect?origin=${encodeURIComponent(window.location.origin)}`)).json();
            if (data?.authUrl) window.location.href = data.authUrl;
            else { setError(data?.errorMessage ?? data?.error ?? 'Could not reach Steam.'); setBusy(false); }
        } catch {
            setError('Could not reach gmAdmin.');
            setBusy(false);
        }
    };

    const submit = async () => {
        if (password !== password2) return setError('The passwords are not the same.');
        setBusy(true);
        setError('');
        try {
            const resp = await fetch('/auth/signup', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ username, password }),
            });
            const data = await resp.json();
            if (data?.error) return setError(data.error);
            window.history.replaceState(null, '', '/servers');
            setAuthData(data);
        } catch (e) {
            setError('Could not reach gmAdmin.');
        } finally {
            setBusy(false);
        }
    };

    return (
        <form onSubmit={(e) => { e.preventDefault(); submit(); }} className="w-full rounded-[inherit]" data-testid="signup-form">
            <CardHeader className="rounded-t-[inherit]">
                <CardTitle className="text-xl xs:text-2xl text-center">Create an account</CardTitle>
                <p className="text-sm text-muted-foreground text-center">Then make your own game servers here.</p>
            </CardHeader>
            <CardContent className="flex flex-col pt-4 gap-4 border-t rounded-b-[inherit] bg-card">
                {error && <div className="text-center text-sm whitespace-pre-wrap text-destructive-inline">{error}</div>}
                <div className="grid gap-1.5 text-left">
                    <Label htmlFor="su-username">Username</Label>
                    <Input id="su-username" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="username" required />
                </div>
                <div className="grid gap-1.5 text-left">
                    <Label htmlFor="su-password">Password</Label>
                    <Input id="su-password" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" required />
                </div>
                <div className="grid gap-1.5 text-left">
                    <Label htmlFor="su-password2">Password again</Label>
                    <Input id="su-password2" type="password" value={password2} onChange={(e) => setPassword2(e.target.value)} autoComplete="new-password" required />
                </div>
                <Button variant="outline" disabled={busy} data-testid="signup-submit">
                    {busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <UserPlusIcon className="mr-2 h-4 w-4" />} Create account
                </Button>
                {steamOn && <>
                    <div className="text-xs text-muted-foreground text-center">or</div>
                    <Button type="button" variant="outline" disabled={busy} onClick={steam} data-testid="signup-steam">Sign up with Steam</Button>
                </>}
                <button type="button" className="text-sm text-muted-foreground hover:text-foreground hover:underline" onClick={() => setLocation('/login')}>
                    Already have an account? Log in
                </button>
            </CardContent>
        </form>
    );
}
