import React, { createContext, useContext, useEffect, useState } from "react";
import ReactDOM from "react-dom/client";
import { Route, Switch, Redirect } from "wouter";
import { Toaster } from "react-hot-toast";
import "@/globals.css";
import { api, setCsrf, setLoggedOutHandler, type User } from "./api";
import Layout from "./components/Layout";
import LoginPage from "./pages/LoginPage";
import ServersPage from "./pages/ServersPage";
import NewServerPage from "./pages/NewServerPage";
import ServerPage from "./pages/ServerPage";
import AccountPage from "./pages/AccountPage";
import UsersPage from "./pages/admin/UsersPage";
import NodesPage from "./pages/admin/NodesPage";
import NodePage from "./pages/admin/NodePage";
import GamesPage from "./pages/admin/GamesPage";
import IntegrationsPage from "./pages/admin/IntegrationsPage";
import ActivityPage from "./pages/admin/ActivityPage";
import SettingsPage from "./pages/admin/SettingsPage";
import { Loader2Icon } from "lucide-react";

export type HubBuild = { version: string, commit: string, builtAt: string };
type AuthState = {
    hubName: string;
    build?: HubBuild | null;
    needsSetup: boolean;
    allowSignup: boolean;
    user: User | null;
};
type AuthCtx = AuthState & {
    setLoggedIn: (user: User, csrf: string) => void;
    refresh: () => Promise<void>;
    logout: () => Promise<void>;
};
const AuthContext = createContext<AuthCtx>(null as any);
export const useAuth = () => useContext(AuthContext);

function App() {
    const [state, setState] = useState<AuthState | null>(null);
    const refresh = async () => {
        const s = await api<AuthState & { csrf: string | null }>('GET', '/api/auth/state');
        setCsrf(s.csrf);
        setState(s);
        document.title = s.hubName;
    };
    useEffect(() => {
        refresh().catch(() => setState({ hubName: 'gmAdmin Hub', needsSetup: false, allowSignup: false, user: null }));
        setLoggedOutHandler(() => setState((s) => s ? { ...s, user: null } : s));
    }, []);

    if (!state) {
        return <div className="h-screen flex items-center justify-center text-muted-foreground"><Loader2Icon className="size-8 animate-spin" /></div>;
    }
    const ctx: AuthCtx = {
        ...state,
        setLoggedIn: (user, csrf) => {
            setCsrf(csrf);
            setState({ ...state, user, needsSetup: false });
            void refresh().catch(() => { }); //picks up what only signed-in admins see (like the build)
        },
        refresh,
        logout: async () => {
            await api('POST', '/api/auth/logout').catch(() => { });
            setCsrf(null);
            setState({ ...state, user: null });
        },
    };
    const admin = state.user?.isAdmin;

    return (
        <AuthContext.Provider value={ctx}>
            {!state.user ? <LoginPage /> : (
                <Layout>
                    <Switch>
                        <Route path="/" component={ServersPage} />
                        <Route path="/servers/new" component={NewServerPage} />
                        <Route path="/servers/:id">{(p) => <ServerPage id={Number(p.id)} />}</Route>
                        <Route path="/account" component={AccountPage} />
                        {admin && <Route path="/admin/users" component={UsersPage} />}
                        {admin && <Route path="/admin/nodes" component={NodesPage} />}
                        {admin && <Route path="/admin/nodes/:id">{(p) => <NodePage id={Number(p.id)} />}</Route>}
                        {admin && <Route path="/admin/games" component={GamesPage} />}
                        {admin && <Route path="/admin/integrations" component={IntegrationsPage} />}
                        {admin && <Route path="/admin/activity" component={ActivityPage} />}
                        {admin && <Route path="/admin/settings" component={SettingsPage} />}
                        <Route><Redirect to="/" /></Route>
                    </Switch>
                </Layout>
            )}
            <Toaster position="top-center" toastOptions={{
                className: '!bg-card !text-foreground !border !shadow-lg',
                style: { maxWidth: 520 },
            }} />
        </AuthContext.Provider>
    );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
        <App />
    </React.StrictMode>,
);
