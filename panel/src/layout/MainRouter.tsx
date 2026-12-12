import { useEffect } from "react";
import { ErrorBoundary } from "react-error-boundary";
import { Redirect, Route as WouterRoute, Switch } from "wouter";
import { PageErrorFallback } from "@/components/ErrorFallback";
import { useAtomValue, useSetAtom } from "jotai";
import { contentRefreshKeyAtom, pageErrorStatusAtom, useSetPageTitle } from "@/hooks/pages";
import { navigate as setLocation } from 'wouter/use-browser-location';
import { useAdminPerms } from "@/hooks/auth";

import Iframe from "@/pages/Iframe";
import NotFound from "@/pages/NotFound";
import TestingPage from "@/pages/TestingPage/TestingPage";
import LiveConsolePage from "@/pages/LiveConsole/LiveConsolePage";
import PlayersPage from "@/pages/Players/PlayersPage";
import BanTemplatesPage from "@/pages/BanTemplates/BanTemplatesPage";
import SystemLogPage from "@/pages/SystemLogPage";
import AddLegacyBanPage from "@/pages/AddLegacyBanPage";
import PlayerDropsPage from "@/pages/PlayerDropsPage/PlayerDropsPage";
import ServerSettingsPage from "@/pages/server/ServerSettingsPage";
import ServerDashboardPage from "@/pages/server/ServerDashboardPage";
import UnauthorizedPage from "@/pages/UnauthorizedPage";
import DiagnosticsPage from "@/pages/Diagnostics/DiagnosticsPage";
import AdvancedPage from "@/pages/AdvancedPage";
import AddonsPage from "@/pages/gmadmin/AddonsPage";
import FilesPage from "@/pages/gmadmin/files/FilesPage";
import WorkshopPage from "@/pages/gmadmin/WorkshopPage";
import PluginsPage from "@/pages/gmadmin/PluginsPage";
import PluginFramePage from "@/pages/gmadmin/PluginFramePage";
import ServersPage from "@/pages/gmadmin/ServersPage";
import NewServerPage from "@/pages/hosting/NewServerPage";
import AdminsPage from "@/pages/gmadmin/AdminsPage";
import WelcomePage from "@/pages/gmadmin/WelcomePage";
import ContentPage from "@/pages/gmadmin/ContentPage";
import HostingPage from "@/pages/hosting/HostingPage";
import AccountPage from "@/pages/hosting/AccountPage";
import NodesPage from "@/pages/hosting/NodesPage";
import NodePage from "@/pages/hosting/NodePage";
import GamesPage from "@/pages/hosting/GamesPage";
import HostOverviewPage from "@/pages/host/HostOverviewPage";
import HomePage from "@/pages/home/HomePage";
import HostRecipesPage from "@/pages/host/HostRecipesPage";
import HostPagesPage from "@/pages/host/HostPagesPage";
import HostNodesPage from "@/pages/host/HostNodesPage";
import HostNodeEditPage from "@/pages/host/HostNodeEditPage";
import HostAddNodePage from "@/pages/host/HostAddNodePage";
import DiscordCallback from "@/pages/auth/DiscordCallback";
import HostExtensionsPage from "@/pages/host/HostExtensionsPage";
import HostPageEditPage from "@/pages/host/HostPageEditPage";
import HostGamePage from "@/pages/host/HostGamePage";
import { AdminsRoute, AllowlistRoute, BansRoute, PlayersRoute } from "@/pages/server/ListRoutes";
import { SourcePickPage } from "@/pages/server/SourcePages";
import HostAccountsPage from "@/pages/host/HostAccountsPage";
import HostSettingsPage from "@/pages/host/HostSettingsPage";
import ServerHistoryPage from "@/pages/server/ServerHistoryPage";
import HostServersPage from "@/pages/host/HostServersPage";
import HostRolesPage from "@/pages/host/roles/HostRolesPage";
import HostRoleEditPage from "@/pages/host/roles/HostRoleEditPage";
import HostAccountEditPage from "@/pages/host/HostAccountEditPage";
import HostShopPage from "@/pages/host/shop/HostShopPage";
import HostShopProductPage from "@/pages/host/shop/HostShopProductPage";
import HostPoolPortsPage from "@/pages/host/HostPoolPortsPage";
import HostNodeAllocationsPage from "@/pages/host/HostNodeAllocationsPage";
import ShopPage from "@/pages/shop/ShopPage";
import ShopCheckoutPage from "@/pages/shop/ShopCheckoutPage";
import ShopCreditsPage from "@/pages/shop/ShopCreditsPage";
import ShopChangePage from "@/pages/shop/ShopChangePage";
import AccPlansPage from "@/pages/shop/AccPlansPage";
import PoolsPage from "@/pages/pools/PoolsPage";
import PoolPortsPage from "@/pages/pools/PoolPortsPage";
import PoolLocationPage from "@/pages/pools/PoolLocationPage";
import PoolRecipeSetupPage from "@/pages/pools/PoolRecipeSetupPage";
import DatabasesPage from "@/pages/pools/DatabasesPage";
import SharedPage from "@/pages/billing/SharedPage";
import AppDashboardPage from "@/pages/apps/AppDashboardPage";
import AppConsolePage from "@/pages/apps/AppConsolePage";
import AppPlayersPage from "@/pages/apps/AppPlayersPage";
import AppHistoryPage from "@/pages/apps/AppHistoryPage";
import AppDiscordPage from "@/pages/apps/AppDiscordPage";
import AppFilesPage from "@/pages/apps/AppFilesPage";
import AppAddressPage from "@/pages/apps/AppAddressPage";
import AppBackupsPage from "@/pages/apps/AppBackupsPage";
import AppAdminsPage from "@/pages/apps/AppAdminsPage";
import AppSettingsPage from "@/pages/apps/AppSettingsPage";
import ServerAddressPage from '@/pages/server/ServerAddressPage';
import OwnAppSetupPage from '@/pages/apps/OwnAppSetupPage';
import NewAppSetupPage from "@/pages/apps/NewAppSetupPage";
import HostAppsPage from "@/pages/apps/HostAppsPage";
import HostStoragePage from "@/pages/apps/HostStoragePage";
import HostSharedPage from "@/pages/host/HostSharedPage";
import HostSharePage from "@/pages/apps/HostSharePage";
import HostAssistantPage from "@/pages/assistant/HostAssistantPage";
import SteamLinkPage from "@/pages/auth/SteamLinkPage";
import HostImportPage from "@/pages/apps/HostImportPage";

const OLD_PATHS: [string, string][] = [
    ['/servers', '/'], ['/players', '/server/players'], ['/history', '/server/history'], ['/allowlist', '/server/allowlist'],
    ['/admins', '/server/admins'], ['/settings', '/server/settings'], ['/nodes', '/host/nodes'], ['/hosting', '/host/accounts'],
    ['/games', '/host/library'], ['/plugins', '/host/extensions'],
];


type RouteType = {
    path: string;
    title: string;
    permission?: string;
    Page: JSX.Element;
};

const allRoutes: RouteType[] = [
    //Global Routes
    {
        path: '/',
        title: 'Home',
        Page: <HomePage />
    },
    {
        path: '/welcome',
        title: 'Welcome',
        permission: 'all_permissions',
        Page: <WelcomePage />
    },
    {
        path: '/servers/new',
        title: 'New server',
        Page: <NewServerPage />
    },
    {
        path: '/servers/new/own/:id',
        title: 'Set up an app',
        Page: <OwnAppSetupPage />
    },
    {
        path: '/servers/new/app/:sid',
        title: 'Set up an app',
        Page: <NewAppSetupPage />
    },
    //an app's pages
    { path: '/app/:id', title: 'App', Page: <AppDashboardPage /> },
    { path: '/app/:id/console', title: 'Console', Page: <AppConsolePage /> },
    { path: '/app/:id/logs', title: 'Console', Page: <AppConsolePage /> },
    { path: '/app/:id/players', title: 'Players', Page: <AppPlayersPage /> },
    { path: '/app/:id/history', title: 'History', Page: <AppHistoryPage /> },
    { path: '/app/:id/discord', title: 'Discord', Page: <AppDiscordPage /> },
    { path: '/app/:id/files', title: 'Files', Page: <AppFilesPage /> },
    { path: '/app/:id/address', title: 'Address', Page: <AppAddressPage /> },
    { path: '/app/:id/backups', title: 'Backups & updates', Page: <AppBackupsPage /> },
    { path: '/app/:id/admins', title: 'Admins', Page: <AppAdminsPage /> },
    { path: '/app/:id/settings', title: 'Settings', Page: <AppSettingsPage /> },
    { path: '/host/servers', title: 'Host servers', permission: 'host.servers', Page: <HostServersPage /> },
    { path: '/host/roles', title: 'Roles', permission: 'host.roles', Page: <HostRolesPage /> },
    { path: '/host/roles/:id', title: 'Role', permission: 'host.roles', Page: <HostRoleEditPage /> },
    { path: '/host/accounts/:id', title: 'Account', permission: 'host.accounts', Page: <HostAccountEditPage /> },
    { path: '/host/apps', title: 'App library', permission: 'host.library', Page: <HostAppsPage /> },
    { path: '/host/import', title: 'Import from ZeroOS', permission: 'host.library', Page: <HostImportPage /> },
    { path: '/host/storage', title: 'Network folders & storage', permission: 'host.library', Page: <HostStoragePage /> },
    { path: '/host/shared', title: 'Shared folders', permission: 'host.library', Page: <HostSharedPage /> },
    { path: '/host/sharing', title: 'Sharing online', permission: 'host.settings', Page: <HostSharePage /> },
    { path: '/host/assistant', title: 'Assistant', permission: 'host.settings', Page: <HostAssistantPage /> },
    {
        path: '/host/nodes',
        title: 'Nodes',
        permission: 'host.nodes',
        Page: <HostNodesPage />
    },
    {
        path: '/host/accounts',
        title: 'Hosting',
        permission: 'host.accounts',
        Page: <HostAccountsPage />
    },
    {
        path: '/account',
        title: 'Account',
        Page: <AccountPage />
    },
    {
        path: '/account/steam',
        title: 'Link Steam',
        Page: <SteamLinkPage />
    },
    { path: '/account/billing', title: 'Plans & billing', Page: <AccPlansPage /> },
    { path: '/account/plans', title: 'Plans & billing', Page: <AccPlansPage /> },
    { path: '/account/plans/:id/change', title: 'Change plan', Page: <ShopChangePage /> },
    { path: '/account/pools', title: 'Your pools', Page: <PoolsPage /> },
    { path: '/account/pools/:id/ports', title: 'Ports', Page: <PoolPortsPage /> },
    { path: '/account/pools/:id/location', title: 'Location', Page: <PoolLocationPage /> },
    { path: '/shop', title: 'Shop', Page: <ShopPage /> },
    { path: '/shop/pay', title: 'Pay', Page: <ShopCheckoutPage /> },
    { path: '/shop/credits', title: 'Buy credits', Page: <ShopCreditsPage /> },
    { path: '/servers/new/recipe/:id', title: 'Setting up', Page: <PoolRecipeSetupPage /> },
    { path: '/server/databases', title: 'Databases', Page: <DatabasesPage /> },
    { path: '/app/:id/databases', title: 'Databases', Page: <DatabasesPage app /> },
    {
        path: '/account/shared',
        title: 'Shared with others',
        Page: <SharedPage />
    },
    { path: '/host/shop', title: 'Shop', permission: 'host.shop', Page: <HostShopPage /> },
    { path: '/host/shop/orders', title: 'Shop · Orders', permission: 'host.shop', Page: <HostShopPage /> },
    { path: '/host/shop/coupons', title: 'Shop · Coupons', permission: 'host.shop', Page: <HostShopPage /> },
    { path: '/host/shop/pay', title: 'Shop · Ways to pay', permission: 'host.shop', Page: <HostShopPage /> },
    { path: '/host/pools/:id/ports', title: 'Pool · Ports', permission: 'host.accounts', Page: <HostPoolPortsPage /> },
    { path: '/host/pools/:id/location', title: 'Pool · Location', permission: 'host.accounts', Page: <PoolLocationPage host /> },
    { path: '/host/shop/products/:id', title: 'Shop · Product', permission: 'host.shop', Page: <HostShopProductPage /> },
    //old addresses: where they are now
    { path: '/host/pricing', title: 'Shop', permission: 'host.shop', Page: <Redirect to="/host/shop" /> },
    { path: '/host/credits', title: 'Shop', permission: 'host.shop', Page: <Redirect to="/host/shop/pay" /> },
    { path: '/host/free', title: 'Shop', permission: 'host.shop', Page: <Redirect to="/host/shop" /> },
    {
        path: '/host/library',
        title: 'Game library',
        permission: 'host.library',
        Page: <GamesPage />
    },
    {
        path: '/server/players',
        title: 'Players',
        Page: <PlayersRoute />
    },
    {
        path: '/server/history',
        title: 'History',
        Page: <ServerHistoryPage />
    },
    {
        path: '/insights/player-drops',
        title: 'Player Drops',
        Page: <PlayerDropsPage />
    },
    {
        path: '/server/allowlist',
        title: 'Allowlist',
        Page: <AllowlistRoute />
    },
    {
        path: '/server/address',
        title: 'Address',
        Page: <ServerAddressPage />
    },
    {
        path: '/server/admins',
        title: 'Admins',
        Page: <AdminsRoute />
    },
    {
        path: '/server/settings',
        title: 'Settings',
        Page: <ServerSettingsPage />
    },
    {
        path: '/system/master-actions',
        title: 'Master Actions',
        //NOTE: content is readonly for unauthorized accounts
        Page: <Iframe legacyUrl="masterActions" />
    },
    {
        path: '/system/diagnostics',
        title: 'Diagnostics',
        Page: <DiagnosticsPage />
    },
    {
        path: '/system/console-log',
        title: 'Console Log',
        permission: 'txadmin.log.view',
        Page: <SystemLogPage pageName="console" />
    },
    {
        path: '/system/action-log',
        title: 'Action Log',
        permission: 'txadmin.log.view',
        Page: <SystemLogPage pageName="action" />
    },

    //Server Routes
    {
        path: '/server',
        title: 'Dashboard',
        Page: <ServerDashboardPage />
    },
    {
        path: '/server/bans',
        title: 'Bans',
        Page: <BansRoute />
    },
    {
        path: '/server/players/source',
        title: 'Where players come from',
        Page: <SourcePickPage />
    },
    {
        path: '/host',
        title: 'Host area',
        permission: 'host.overview',
        Page: <HostOverviewPage />
    },
    {
        path: '/host/pages',
        title: 'Website pages',
        permission: 'host.pages',
        Page: <HostPagesPage />
    },
    {
        path: '/host/recipes',
        title: 'Recipes',
        permission: 'host.library',
        Page: <HostRecipesPage />
    },
    {
        path: '/host/settings',
        title: 'Host settings',
        permission: 'host.settings',
        Page: <HostSettingsPage />
    },
    {
        path: '/server/console',
        title: 'Live Console',
        permission: 'console.view',
        Page: <LiveConsolePage />
    },
    {
        path: '/server/plugins',
        title: 'Plugins',
        Page: <ContentPage kind="plugins" />
    },
    {
        path: '/server/mods',
        title: 'Mods',
        Page: <ContentPage kind="mods" />
    },
    {
        path: '/server/node',
        title: 'Settings',
        Page: <ServerSettingsPage />
    },
    {
        path: '/server/files',
        title: 'Files',
        Page: <FilesPage />
    },
    {
        path: '/server/addons',
        title: 'Addons',
        Page: <AddonsPage />
    },
    {
        path: '/server/workshop',
        title: 'Workshop',
        Page: <WorkshopPage />
    },
    {
        path: '/host/extensions',
        title: 'Plugins',
        Page: <HostExtensionsPage />
    },
    {
        path: '/server/server-log',
        title: 'Server Log',
        permission: 'server.log.view',
        Page: <Iframe legacyUrl="serverLog" />
    },
    {
        path: '/server/cfg-editor',
        title: 'CFG Editor',
        permission: 'server.cfg.editor',
        Page: <Iframe legacyUrl="cfgEditor" />
    },
    {
        path: '/advanced',
        title: 'Advanced',
        permission: 'all_permissions',
        Page: <AdvancedPage />
    },

    //No nav routes
    {
        path: '/settings/ban-templates',
        title: 'Ban Templates',
        //NOTE: content is readonly for unauthorized accounts
        Page: <BanTemplatesPage />
    },
    {
        path: '/ban-identifiers',
        title: 'Ban Identifiers',
        Page: <AddLegacyBanPage />
    },
    //FIXME: decide on how to organize the url for the player drops page - /server/ prefix?
    //       This will likely be a part of the insights page, eventually
    // {
    //     path: '/player-crashes',
    //     title: 'Player Crashes',
    //     children: <PlayerCrashesPage />
    // },
];


function Route(route: RouteType) {
    const { hasPerm } = useAdminPerms();
    const setPageTitle = useSetPageTitle();
    setPageTitle(route.title);
    const nodeToRender = route.permission && !hasPerm(route.permission)
        ? <UnauthorizedPage pageName={route.title} permission={route.permission} />
        : route.Page;
    return <WouterRoute path={route.path}>{nodeToRender}</WouterRoute>
}


export function MainRouterInner() {
    return (
        <Switch>
            {allRoutes.map((route) => <Route key={route.path} {...route} />)}

            {/* Other Routes - they need to set the title manuually */}
            <WouterRoute path="/plugin/:pluginId/:pageId"><PluginFramePage /></WouterRoute>
            <WouterRoute path="/login/discord"><DiscordCallback /></WouterRoute>
            <WouterRoute path="/host/pages/new"><HostPageEditPage id={null} /></WouterRoute>
            <WouterRoute path="/host/pages/:id">{(params) => <HostPageEditPage key={params.id} id={Number(params.id)} />}</WouterRoute>
            <WouterRoute path="/host/library/:id">{(params) => <HostGamePage id={Number(params.id)} />}</WouterRoute>
            <WouterRoute path="/host/nodes/add"><HostAddNodePage /></WouterRoute>
            <WouterRoute path="/host/nodes/:id/allocations">{(params) => <HostNodeAllocationsPage key={params.id} id={Number(params.id)} />}</WouterRoute>
            <WouterRoute path="/host/nodes/:id">{(params) => <HostNodeEditPage key={params.id} id={Number(params.id)} />}</WouterRoute>
            {/* where pages used to be */}
            {OLD_PATHS.map(([from, to]) => (
                <WouterRoute key={from} path={from}><Redirect to={to} replace /></WouterRoute>
            ))}
            <WouterRoute path="/nodes/:id">{(params) => <Redirect to={`/host/nodes/${params.id}`} replace />}</WouterRoute>
            {import.meta.env.DEV && (
                <WouterRoute path="/test"><TestingPage /></WouterRoute>
            )}
            <WouterRoute component={NotFound} />
        </Switch>
    );
}


export default function MainRouter() {
    const setPageErrorStatus = useSetAtom(pageErrorStatusAtom);
    const contentRefreshKey = useAtomValue(contentRefreshKeyAtom);

    return (
        <ErrorBoundary
            key={contentRefreshKey}
            FallbackComponent={PageErrorFallback}
            onError={() => {
                console.log('Page ErrorBoundary caught an error');
                setPageErrorStatus(true);
            }}
            onReset={() => {
                console.log('Page ErrorBoundary reset');
                setLocation('/');
                setPageErrorStatus(false);
            }}
        >
            <MainRouterInner />
        </ErrorBoundary>
    );
}
