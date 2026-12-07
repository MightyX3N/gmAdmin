import { useState } from "react";
import { Loader2Icon } from "lucide-react";
import { LogoFullSquareGreen } from "@/components/Logos";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { api, type User } from "../api";
import { Field } from "../components/bits";
import { useAuth } from "../main";

/**
 * Log in, first-run setup (the host admin account), or sign up when the host allows it
 */
export default function LoginPage() {
    const { needsSetup, allowSignup, hubName, setLoggedIn } = useAuth();
    const [mode, setMode] = useState<'login' | 'signup' | 'setup'>(needsSetup ? 'setup' : 'login');
    const [username, setUsername] = useState('');
    const [email, setEmail] = useState('');
    const [password, setPassword] = useState('');
    const [password2, setPassword2] = useState('');
    const [error, setError] = useState('');
    const [busy, setBusy] = useState(false);

    const submit = async (e: React.FormEvent) => {
        e.preventDefault();
        setError('');
        if (mode !== 'login' && password !== password2) return setError('The passwords don\'t match.');
        setBusy(true);
        try {
            const path = mode === 'login' ? '/api/auth/login' : mode === 'setup' ? '/api/auth/setup' : '/api/auth/signup';
            const resp = await api<{ user: User, csrf: string, offerLocalNode?: boolean }>('POST', path, { username, email, password });
            if (resp.offerLocalNode) window.history.replaceState(null, '', '/admin/nodes?local=1');
            setLoggedIn(resp.user, resp.csrf);
        } catch (err) {
            setError((err as Error).message);
        } finally {
            setBusy(false);
        }
    };

    return (
        <div className="min-h-screen flex items-center justify-center p-4 bg-background">
            <Card className="w-full max-w-md p-6 sm:p-8 grid gap-6">
                <div className="flex flex-col items-center gap-3 text-center">
                    <LogoFullSquareGreen className="h-11" />
                    <div className="text-muted-foreground text-sm">{hubName}</div>
                </div>
                {mode === 'setup' && (
                    <div className="rounded-md border border-info/40 bg-info/10 p-3 text-sm">
                        Welcome! Create the host admin account to set up your hub.
                    </div>
                )}
                <form onSubmit={submit} className="grid gap-4">
                    <Field label={mode === 'login' ? 'Username or email' : 'Username'}>
                        <Input autoFocus autoComplete="username" value={username} onChange={(e) => setUsername(e.target.value)} required />
                    </Field>
                    {mode !== 'login' && (
                        <Field label="Email">
                            <Input type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} required />
                        </Field>
                    )}
                    <Field label="Password" hint={mode !== 'login' ? 'At least 8 characters.' : undefined}>
                        <Input type="password" autoComplete={mode === 'login' ? 'current-password' : 'new-password'} value={password} onChange={(e) => setPassword(e.target.value)} required />
                    </Field>
                    {mode !== 'login' && (
                        <Field label="Repeat the password">
                            <Input type="password" autoComplete="new-password" value={password2} onChange={(e) => setPassword2(e.target.value)} required />
                        </Field>
                    )}
                    {error && <div className="text-sm text-destructive-inline">{error}</div>}
                    <Button type="submit" disabled={busy} className="w-full">
                        {busy && <Loader2Icon className="size-4 mr-2 animate-spin" />}
                        {mode === 'login' ? 'Log in' : mode === 'setup' ? 'Create admin account' : 'Create account'}
                    </Button>
                </form>
                {allowSignup && mode !== 'setup' && (
                    <div className="text-center text-sm text-muted-foreground">
                        {mode === 'login'
                            ? <>No account? <button className="text-accent hover:underline" onClick={() => { setMode('signup'); setError(''); }}>Sign up</button></>
                            : <>Have an account? <button className="text-accent hover:underline" onClick={() => { setMode('login'); setError(''); }}>Log in</button></>}
                    </div>
                )}
            </Card>
        </div>
    );
}
