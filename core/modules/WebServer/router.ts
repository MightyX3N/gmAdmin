import { txDevEnv } from '@core/globalData';
import Router from '@koa/router';

import * as routes from '@routes/index';
import { apiAuthMw, hostAuthMw, intercomAuthMw, webAuthMw } from './middlewares/authMws';


/**
 * Router factory
 */
export default () => {
    const router = new Router();
    /**
     * Logins, sign-ups and the first setup: an address that fails too often waits a while. Only failed tries count
     * (a wrong password, a refused Steam account, a taken name), so using it normally never locks anyone out.
     */
    const fails = new Map<string, { n: number, first: number, until: number }>();
    const authLimiter = async (ctx: any, next: Function) => {
        const ip = ctx.txVars.realIP;
        const now = Date.now();
        const windowMs = txConfig.webServer.limiterMinutes * 60_000;
        const f = fails.get(ip);
        if (f && f.until > now) {
            const at = new Date(f.until).toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
            const msg = `Too many failed tries from your address. Try again after ${at}.`;
            ctx.status = 429;
            ctx.body = { error: msg, errorTitle: 'Too many failed tries.', errorMessage: msg };
            return;
        }
        await next();
        const b = ctx.body as any;
        const failed = ctx.status >= 400 || (b && typeof b === 'object' && (b.error || b.errorCode || b.errorTitle));
        if (!failed) return;
        const cur = f && now - f.first < windowMs ? f : { n: 0, first: now, until: 0 };
        cur.n++;
        if (cur.n >= txConfig.webServer.limiterAttempts) cur.until = now + windowMs;
        fails.set(ip, cur);
        if (fails.size > 5000) for (const [k, v] of fails) if (v.until < now && now - v.first > windowMs) fails.delete(k);
    };

    //Rendered Pages
    router.get('/legacy/adminManager', webAuthMw, routes.adminManager_page);
    router.get('/legacy/cfgEditor', webAuthMw, routes.cfgEditor_page);
    router.get('/legacy/masterActions', webAuthMw, routes.masterActions_page);
    router.get('/legacy/resources', webAuthMw, routes.resources);
    router.get('/legacy/serverLog', webAuthMw, routes.serverLog);
    // FIXME:NEXT:UPDATE rename route handler
    router.get('/legacy/allowlist', webAuthMw, routes.whitelist_page);

    //Authentication
    router.get('/auth/self', apiAuthMw, routes.auth_self);
    router.post('/auth/password', authLimiter, routes.auth_verifyPassword);
    router.get('/auth/signup', routes.auth_signupInfo);
    router.get('/auth/email-check', authLimiter, routes.auth_emailCheckLink);
    router.post('/auth/signup', authLimiter, routes.auth_signupSave);
    router.post('/auth/logout', routes.auth_logout);
    router.get('/auth/setup', routes.auth_setupInfo);
    router.post('/auth/setup', authLimiter, routes.auth_setupSave);
    router.get('/auth/cfxre/redirect', routes.auth_providerRedirect);
    router.post('/auth/cfxre/callback', authLimiter, routes.auth_providerCallback);
    router.get('/auth/discord/redirect', routes.auth_discordRedirect);
    router.post('/auth/discord/callback', authLimiter, routes.auth_discordCallback);
    router.post('/auth/changePassword', apiAuthMw, routes.auth_changePassword);
    router.get('/auth/getIdentifiers', apiAuthMw, routes.auth_getIdentifiers);
    router.post('/auth/changeIdentifiers', apiAuthMw, routes.auth_changeIdentifiers);
    router.get('/auth/steam', apiAuthMw, routes.auth_steamLinkInfo);
    router.post('/auth/steam/link', apiAuthMw, routes.auth_steamLinkStart);
    router.post('/auth/steam/link/callback', apiAuthMw, routes.auth_steamLinkCallback);
    router.post('/auth/steam/unlink', apiAuthMw, routes.auth_steamUnlink);

    //Admin Manager
    router.post('/adminManager/getModal/:modalType', webAuthMw, routes.adminManager_getModal);
    router.post('/adminManager/:action', apiAuthMw, routes.adminManager_actions);

    //Settings
    router.get('/settings/configs', apiAuthMw, routes.settings_getConfigs);
    router.post('/settings/configs/:card', apiAuthMw, routes.settings_saveConfigs);
    router.get('/settings/banTemplates', apiAuthMw, routes.settings_getBanTemplates);
    router.post('/settings/banTemplates', apiAuthMw, routes.settings_saveBanTemplates);
    router.post('/settings/resetServerDataPath', apiAuthMw, routes.settings_resetServerDataPath);

    //Master Actions
    router.get('/masterActions/backupDatabase', webAuthMw, routes.masterActions_getBackup);
    router.post('/masterActions/:action', apiAuthMw, routes.masterActions_actions);

    //FXServer
    router.post('/fxserver/controls', apiAuthMw, routes.fxserver_controls);
    router.post('/fxserver/commands', apiAuthMw, routes.fxserver_commands);
    router.get('/fxserver/downloadLog', webAuthMw, routes.fxserver_downloadLog);
    router.post('/fxserver/schedule', apiAuthMw, routes.fxserver_schedule);

    //CFG Editor
    router.post('/cfgEditor/save', apiAuthMw, routes.cfgEditor_save);

    //Control routes
    router.post('/intercom/:scope', intercomAuthMw, routes.intercom);

    //Diagnostic routes
    router.get('/diagnostics/getDiagnostics', apiAuthMw, routes.diagnostics_getDiagnostics);
    router.post('/diagnostics/sendReport', apiAuthMw, routes.diagnostics_sendReport);
    router.post('/advanced/run', apiAuthMw, routes.advanced_runCommand);

    //Data routes
    router.get('/serverLog/partial', apiAuthMw, routes.serverLogPartial);
    router.get('/systemLog/:scope', apiAuthMw, routes.systemLogs);
    router.get('/perfChartData/:thread', apiAuthMw, routes.perfChart);
    router.get('/playerDropsData', apiAuthMw, routes.playerDrops);

    /*
        FIXME: reorganizar TODAS rotas de logs, incluindo listagem e download
        /logs/:logpage - WEB
        /logs/:log/list - API
        /logs/:log/partial - API
        /logs/:log/download - WEB
    */

    //History routes
    router.get('/history/stats', apiAuthMw, routes.history_stats);
    router.get('/history/search', apiAuthMw, routes.history_search);
    router.get('/history/action', apiAuthMw, routes.history_actionModal);
    router.post('/history/:action', apiAuthMw, routes.history_actions);

    //Player routes
    router.get('/player', apiAuthMw, routes.player_modal);
    router.get('/player/stats', apiAuthMw, routes.player_stats);
    router.get('/player/search', apiAuthMw, routes.player_search);
    router.post('/player/checkJoin', intercomAuthMw, routes.player_checkJoin);
    router.post('/player/:action', apiAuthMw, routes.player_actions);
    router.get('/whitelist/:table', apiAuthMw, routes.whitelist_list);
    router.post('/whitelist/:table/:action', apiAuthMw, routes.whitelist_actions);

    //gmAdmin routes
    router.get('/gmadmin/servers', apiAuthMw, routes.gmadmin_serversList);
    router.get('/gmadmin/history', apiAuthMw, routes.gmadmin_serverHistory);
    //home server (host): NAS, backups of apps, sharing online, moving from ZeroOS
    router.get('/gmadmin/nas/machines', apiAuthMw, routes.gmadmin_agentMachines);
    router.get('/gmadmin/nas', apiAuthMw, routes.gmadmin_nasGet);
    router.post('/gmadmin/nas/discover', apiAuthMw, routes.gmadmin_nasDiscover);
    router.post('/gmadmin/nas/list', apiAuthMw, routes.gmadmin_nasList);
    router.post('/gmadmin/nas/shares', apiAuthMw, routes.gmadmin_nasAdd);
    router.delete('/gmadmin/nas/shares/:sid', apiAuthMw, routes.gmadmin_nasRemove);
    router.post('/gmadmin/nas/shares/:sid/reconnect', apiAuthMw, routes.gmadmin_nasReconnect);
    router.put('/gmadmin/nas/shares/:sid/login', apiAuthMw, routes.gmadmin_nasLogin);
    router.put('/gmadmin/nas/files-nas', apiAuthMw, routes.gmadmin_nasFilesNas);
    router.get('/gmadmin/app-backups', apiAuthMw, routes.gmadmin_backupsGet);
    router.put('/gmadmin/app-backups', apiAuthMw, routes.gmadmin_backupsPlan);
    router.post('/gmadmin/app-backups/run', apiAuthMw, routes.gmadmin_backupsRun);
    router.post('/gmadmin/app-backups/:app/:file/install', apiAuthMw, routes.gmadmin_backupsInstall);
    router.delete('/gmadmin/app-backups/:app/:file', apiAuthMw, routes.gmadmin_backupsDelete);
    router.get('/gmadmin/sharing', apiAuthMw, routes.gmadmin_sharingGet);
    router.post('/gmadmin/sharing/claim', apiAuthMw, routes.gmadmin_sharingClaim);
    router.get('/gmadmin/sharing/claim', apiAuthMw, routes.gmadmin_sharingClaimPoll);
    router.post('/gmadmin/sharing/key', apiAuthMw, routes.gmadmin_sharingKey);
    router.delete('/gmadmin/sharing', apiAuthMw, routes.gmadmin_sharingUnlink);
    router.post('/gmadmin/sharing/refresh', apiAuthMw, routes.gmadmin_sharingRefresh);
    router.post('/gmadmin/sharing/ports', apiAuthMw, routes.gmadmin_sharingPort);
    router.delete('/gmadmin/sharing/tunnels/:tid', apiAuthMw, routes.gmadmin_sharingRemove);
    router.get('/gmadmin/sharing/router', apiAuthMw, routes.gmadmin_routerGet);
    router.post('/gmadmin/sharing/forwards', apiAuthMw, routes.gmadmin_routerForward);
    router.delete('/gmadmin/sharing/forwards/:port', apiAuthMw, routes.gmadmin_routerUnforward);
    router.get('/gmadmin/import', apiAuthMw, routes.gmadmin_zeroosGet);
    router.post('/gmadmin/import/apps/:id', apiAuthMw, routes.gmadmin_zeroosTakeOver);
    router.get('/gmadmin/import/backups', apiAuthMw, routes.gmadmin_zeroosBackups);
    router.post('/gmadmin/import/backups/:app/:file/install', apiAuthMw, routes.gmadmin_zeroosBackupInstall);
    //apps (run by gmAdmin's agent)
    router.get('/gmadmin/agent', apiAuthMw, routes.gmadmin_agentInfo);
    router.post('/gmadmin/agent/install', apiAuthMw, routes.gmadmin_agentInstall);
    router.get('/gmadmin/assistant', apiAuthMw, routes.gmadmin_assistantInfo);
    router.post('/gmadmin/assistant/ask', apiAuthMw, routes.gmadmin_assistantAsk);
    router.get('/gmadmin/assistant/jobs/:id', apiAuthMw, routes.gmadmin_assistantJob);
    router.post('/gmadmin/assistant/run', apiAuthMw, routes.gmadmin_assistantRun);
    router.post('/gmadmin/assistant/no', apiAuthMw, routes.gmadmin_assistantNo);
    router.post('/gmadmin/assistant/stop', apiAuthMw, routes.gmadmin_assistantStop);
    router.get('/gmadmin/assistant/settings', apiAuthMw, routes.gmadmin_assistantSettingsGet);
    router.put('/gmadmin/assistant/settings', apiAuthMw, routes.gmadmin_assistantSettingsSave);
    router.post('/gmadmin/assistant/models', apiAuthMw, routes.gmadmin_assistantModels);
    router.post('/gmadmin/assistant/test', apiAuthMw, routes.gmadmin_assistantTest);
    router.get('/gmadmin/assistant/ollama', apiAuthMw, routes.gmadmin_assistantOllamaGet);
    router.post('/gmadmin/assistant/ollama/install', apiAuthMw, routes.gmadmin_assistantOllamaInstall);
    router.post('/gmadmin/assistant/ollama/pull', apiAuthMw, routes.gmadmin_assistantOllamaPull);
    router.get('/gmadmin/store', apiAuthMw, routes.gmadmin_storeList);
    router.post('/gmadmin/store/check', apiAuthMw, routes.gmadmin_composeCheck);
    router.get('/gmadmin/store/:sid', apiAuthMw, routes.gmadmin_storeApp);
    router.post('/gmadmin/store/:sid/accounts', apiAuthMw, routes.gmadmin_storeForAccounts);
    router.get('/gmadmin/store/:sid/icon', webAuthMw, routes.gmadmin_storeIcon);
    router.get('/gmadmin/prefs', apiAuthMw, routes.gmadmin_prefsGet);
    router.put('/gmadmin/prefs', apiAuthMw, routes.gmadmin_prefsSet);
    router.get('/gmadmin/icon/:kind/:id', webAuthMw, routes.gmadmin_iconGet);
    router.put('/gmadmin/icon/:kind/:id', apiAuthMw, routes.gmadmin_iconSet);
    router.post('/gmadmin/apps', apiAuthMw, routes.gmadmin_appInstall);
    router.get('/gmadmin/ready-apps', apiAuthMw, routes.gmadmin_readyApps);
    router.post('/gmadmin/own-apps', apiAuthMw, routes.gmadmin_ownAppAdd);
    router.get('/gmadmin/own-apps/:id', apiAuthMw, routes.gmadmin_ownAppGet);
    router.put('/gmadmin/own-apps/:id', apiAuthMw, routes.gmadmin_ownAppSet);
    router.delete('/gmadmin/own-apps/:id', apiAuthMw, routes.gmadmin_ownAppSet);
    router.get('/gmadmin/apps/:id', apiAuthMw, routes.gmadmin_appGet);
    router.delete('/gmadmin/apps/:id', apiAuthMw, routes.gmadmin_appRemove);
    router.get('/gmadmin/apps/:id/stats', apiAuthMw, routes.gmadmin_appStats);
    router.post('/gmadmin/apps/:id/start', apiAuthMw, routes.gmadmin_appStart);
    router.post('/gmadmin/apps/:id/setup/retry', apiAuthMw, routes.gmadmin_appSetupRetry);
    //the app's database in Adminer: what it is, closing it, and its pages (opened in a tab: the session, no API header)
    //(the pages first: the router doesn't tell /database from /database/)
    router.all('/gmadmin/apps/:id/database/(.*)', webAuthMw, routes.gmadmin_appDatabasePages);
    router.get('/gmadmin/apps/:id/database', apiAuthMw, routes.gmadmin_appDatabaseInfo);
    router.delete('/gmadmin/apps/:id/database', apiAuthMw, routes.gmadmin_appDatabaseClose);
    router.post('/gmadmin/apps/:id/stop', apiAuthMw, routes.gmadmin_appStop);
    router.post('/gmadmin/apps/:id/restart', apiAuthMw, routes.gmadmin_appRestart);
    router.get('/gmadmin/apps/:id/logs', apiAuthMw, routes.gmadmin_appLogs);
    router.post('/gmadmin/apps/:id/console', apiAuthMw, routes.gmadmin_appConsoleRun);
    router.get('/gmadmin/apps/:id/history', apiAuthMw, routes.gmadmin_appHistoryGet);
    router.get('/gmadmin/apps/:id/players', apiAuthMw, routes.gmadmin_appPlayersGet);
    router.put('/gmadmin/apps/:id/players/settings', apiAuthMw, routes.gmadmin_appPlayersSettings);
    router.post('/gmadmin/apps/:id/players/allow', apiAuthMw, routes.gmadmin_appAllowAdd);
    router.delete('/gmadmin/apps/:id/players/allow/:userId', apiAuthMw, routes.gmadmin_appAllowRemove);
    router.post('/gmadmin/apps/:id/players/bans', apiAuthMw, routes.gmadmin_appBanAdd);
    router.delete('/gmadmin/apps/:id/players/bans/:banId', apiAuthMw, routes.gmadmin_appBanRevoke);
    router.post('/gmadmin/apps/:id/players/key', apiAuthMw, routes.gmadmin_appPlayersKey);
    router.get('/gmadmin/apps/:id/discord', apiAuthMw, routes.gmadmin_appDiscordGet);
    router.put('/gmadmin/apps/:id/discord', apiAuthMw, routes.gmadmin_appDiscordSet);
    router.get('/gmadmin/apps/:id/open', apiAuthMw, routes.gmadmin_appOpen);
    router.put('/gmadmin/apps/:id/net', apiAuthMw, routes.gmadmin_appNet);
    router.put('/gmadmin/apps/:id/ports', apiAuthMw, routes.gmadmin_appPorts);
    router.put('/gmadmin/apps/:id/lan', apiAuthMw, routes.gmadmin_appLan);
    router.put('/gmadmin/apps/:id/main', apiAuthMw, routes.gmadmin_appMain);
    router.put('/gmadmin/apps/:id/gpu', apiAuthMw, routes.gmadmin_appGpu);
    router.put('/gmadmin/apps/:id/folders', apiAuthMw, routes.gmadmin_appFolders);
    router.put('/gmadmin/apps/:id/name', apiAuthMw, routes.gmadmin_appRename);
    router.post('/gmadmin/apps/:id/move', apiAuthMw, routes.gmadmin_appMove);
    router.post('/gmadmin/apps/:id/update', apiAuthMw, routes.gmadmin_appUpdate);
    router.post('/gmadmin/apps/:id/check', apiAuthMw, routes.gmadmin_appCheck);
    router.put('/gmadmin/apps/:id/builds', apiAuthMw, routes.gmadmin_appBuilds);
    router.post('/gmadmin/apps/:id/undo', apiAuthMw, routes.gmadmin_appUndo);
    router.delete('/gmadmin/apps/:id/undo', apiAuthMw, routes.gmadmin_appDropUndo);
    router.get('/gmadmin/apps/:id/backups', apiAuthMw, routes.gmadmin_appBackups);
    router.post('/gmadmin/apps/:id/backups', apiAuthMw, routes.gmadmin_appBackupMake);
    router.put('/gmadmin/apps/:id/backups/auto', apiAuthMw, routes.gmadmin_appBackupAuto);
    router.post('/gmadmin/apps/:id/backups/:file/restore', apiAuthMw, routes.gmadmin_appBackupRestore);
    router.delete('/gmadmin/apps/:id/backups/:file', apiAuthMw, routes.gmadmin_appBackupDelete);
    router.get('/gmadmin/apps/:id/backups/:file/download', webAuthMw, routes.gmadmin_appBackupDownload);
    router.get('/gmadmin/apps/:id/jobs/:jid', apiAuthMw, routes.gmadmin_appJob);
    router.get('/gmadmin/apps/:id/compose', apiAuthMw, routes.gmadmin_appComposeGet);
    router.put('/gmadmin/apps/:id/compose', apiAuthMw, routes.gmadmin_appComposeSave);
    router.get('/gmadmin/apps/:id/admins', apiAuthMw, routes.gmadmin_appAdminsGet);
    router.post('/gmadmin/apps/:id/admins', apiAuthMw, routes.gmadmin_appAdminsSave);
    router.get('/gmadmin/folders/roots', apiAuthMw, routes.gmadmin_folderRoots);
    router.get('/gmadmin/folders', apiAuthMw, routes.gmadmin_folderList);
    router.post('/gmadmin/folders', apiAuthMw, routes.gmadmin_folderMake);
    router.get('/gmadmin/player-sources', apiAuthMw, routes.gmadmin_sourcesGet);
    router.get('/gmadmin/server-admins', apiAuthMw, routes.gmadmin_serverAdminsGet);
    router.post('/gmadmin/server-admins', apiAuthMw, routes.gmadmin_serverAdminsSave);
    router.post('/gmadmin/player-sources', apiAuthMw, routes.gmadmin_sourcesSet);
    router.get('/gmadmin/list/:kind', apiAuthMw, routes.gmadmin_listGet);
    router.post('/gmadmin/list/:kind/:action', apiAuthMw, routes.gmadmin_listAction);
    router.post('/gmadmin/servers/add', apiAuthMw, routes.gmadmin_serversAdd);
    router.post('/gmadmin/servers/:id/remove', apiAuthMw, routes.gmadmin_serversRemove);
    router.get('/gmadmin/welcome', apiAuthMw, routes.gmadmin_welcomeGet);
    router.get('/gmadmin/recipes', apiAuthMw, routes.gmadmin_recipesList);
    router.get('/gmadmin/shared-folders', apiAuthMw, routes.gmadmin_sharedFoldersList);
    router.post('/gmadmin/welcome', apiAuthMw, routes.gmadmin_welcomeDone);
    router.get('/gmadmin/node-server', apiAuthMw, routes.gmadmin_nodeServerGet);
    router.get('/gmadmin/restarts', apiAuthMw, routes.gmadmin_restartsGet);
    router.get('/gmadmin/dashboard', apiAuthMw, routes.gmadmin_dashboardGet);
    router.post('/gmadmin/restarts', apiAuthMw, routes.gmadmin_restartsSave);
    router.get('/gmadmin/admins', apiAuthMw, routes.gmadmin_adminsList);
    router.get('/gmadmin/content', apiAuthMw, routes.gmadmin_contentInfo);
    router.get('/gmadmin/content/search', apiAuthMw, routes.gmadmin_contentSearch);
    router.post('/gmadmin/content/install', apiAuthMw, routes.gmadmin_contentInstall);
    router.post('/gmadmin/content/remove', apiAuthMw, routes.gmadmin_contentRemove);
    router.post('/gmadmin/admins/hosting', apiAuthMw, routes.gmadmin_adminHostingSet);
    router.post('/gmadmin/admins/email', apiAuthMw, routes.gmadmin_adminEmailSet);
    router.get('/gmadmin/account', apiAuthMw, routes.gmadmin_accountGet);
    router.post('/gmadmin/account/email', apiAuthMw, routes.gmadmin_accountEmail);
    router.post('/gmadmin/account/email/check', apiAuthMw, routes.gmadmin_accountEmailCheck);
    router.get('/gmadmin/billing', apiAuthMw, routes.gmadmin_billingGet);
    router.get('/gmadmin/shop', apiAuthMw, routes.gmadmin_shopGet);
    router.post('/gmadmin/shop/quote', apiAuthMw, routes.gmadmin_shopQuote);
    router.post('/gmadmin/shop/checkout', apiAuthMw, routes.gmadmin_shopCheckout);
    router.post('/gmadmin/shop/pack', apiAuthMw, routes.gmadmin_shopPack);
    router.post('/gmadmin/shop/plans/:id/quote', apiAuthMw, routes.gmadmin_shopChangeQuote);
    router.post('/gmadmin/shop/plans/:id/change', apiAuthMw, routes.gmadmin_shopChange);
    router.post('/gmadmin/shop/plans/:id/cancel', apiAuthMw, routes.gmadmin_shopCancel);
    router.post('/gmadmin/shop/plans/:id/pay', apiAuthMw, routes.gmadmin_shopPayNow);
    router.get('/gmadmin/shop/portal', apiAuthMw, routes.gmadmin_shopPortal);
    router.get('/gmadmin/host-servers', apiAuthMw, routes.gmadmin_hostServersGet);
    router.post('/gmadmin/host-servers/adopt', apiAuthMw, routes.gmadmin_hostServersAdopt);
    router.get('/gmadmin/pools', apiAuthMw, routes.gmadmin_poolsGet);
    router.get('/gmadmin/pools/:id/ports', apiAuthMw, routes.gmadmin_poolPortsGet);
    router.put('/gmadmin/pools/:id/ports/:alloc', apiAuthMw, routes.gmadmin_poolPortSet);
    router.get('/gmadmin/pools/:id/location', apiAuthMw, routes.gmadmin_poolLocationGet);
    router.post('/gmadmin/pools/:id/move', apiAuthMw, routes.gmadmin_poolMove);
    router.put('/gmadmin/pools/:id', apiAuthMw, routes.gmadmin_poolRename);
    router.get('/gmadmin/pool-recipes', apiAuthMw, routes.gmadmin_poolRecipesGet);
    for (const base of ['/gmadmin/databases', '/gmadmin/apps/:id/databases']) {
        router.get(base, apiAuthMw, routes.gmadmin_databasesGet);
        router.post(`${base}/install`, apiAuthMw, routes.gmadmin_databasesInstall);
        router.post(base, apiAuthMw, routes.gmadmin_databasesNew);
        router.get(`${base}/:db`, apiAuthMw, routes.gmadmin_databaseDetailsGet);
        router.post(`${base}/:db/password`, apiAuthMw, routes.gmadmin_databasePassword);
        router.delete(`${base}/:db`, apiAuthMw, routes.gmadmin_databaseDelete);
    }
    router.post('/gmadmin/pool-recipes/run', apiAuthMw, routes.gmadmin_poolRecipeRun);
    router.get('/gmadmin/pool-recipes/runs/:id', apiAuthMw, routes.gmadmin_poolRecipeRunGet);
    router.post('/gmadmin/pool-recipes/runs/:id/retry', apiAuthMw, routes.gmadmin_poolRecipeRetry);
    router.get('/gmadmin/transfers/check', apiAuthMw, routes.gmadmin_transfersCheck);
    router.post('/gmadmin/transfers', apiAuthMw, routes.gmadmin_transfersStart);
    router.post('/gmadmin/transfers/:id/accept', apiAuthMw, routes.gmadmin_transfersAccept);
    router.post('/gmadmin/transfers/:id/drop', apiAuthMw, routes.gmadmin_transfersDrop);
    router.get('/gmadmin/plans', apiAuthMw, routes.gmadmin_plansGet);
    router.get('/gmadmin/shares', apiAuthMw, routes.gmadmin_sharesGet);
    router.post('/gmadmin/shares/invite', apiAuthMw, routes.gmadmin_sharesInvite);
    router.post('/gmadmin/shares/:id', apiAuthMw, routes.gmadmin_sharesEdit);
    router.post('/gmadmin/shares/:id/accept', apiAuthMw, routes.gmadmin_sharesAccept);
    router.post('/gmadmin/shares/:id/remove', apiAuthMw, routes.gmadmin_sharesRemove);
    router.post('/gmadmin/account/api-keys', apiAuthMw, routes.gmadmin_accountApiKeyAdd);
    router.post('/gmadmin/account/api-keys/:id/delete', apiAuthMw, routes.gmadmin_accountApiKeyDelete);
    router.post('/gmadmin/node-server', apiAuthMw, routes.gmadmin_nodeServerUpdate);
    router.post('/gmadmin/node-server/reinstall', apiAuthMw, routes.gmadmin_nodeServerReinstall);
    router.post('/gmadmin/node-server/move', apiAuthMw, routes.gmadmin_nodeServerMove);
    router.get('/gmadmin/game', apiAuthMw, routes.gmadmin_gameGet);
    router.post('/gmadmin/game', apiAuthMw, routes.gmadmin_gameSave);
    router.get('/gmadmin/serverUpdate', apiAuthMw, routes.gmadmin_serverUpdateGet);
    router.post('/gmadmin/serverUpdate', apiAuthMw, routes.gmadmin_serverUpdatePost);
    router.get('/gmadmin/addons', apiAuthMw, routes.gmadmin_addonsGet);
    router.post('/gmadmin/addons/:action', apiAuthMw, routes.gmadmin_addonsAction);
    router.get('/gmadmin/workshop', apiAuthMw, routes.gmadmin_workshopGet);
    router.get('/gmadmin/workshop/collection', apiAuthMw, routes.gmadmin_workshopCollectionGet);
    router.get('/gmadmin/workshop/browse', apiAuthMw, routes.gmadmin_workshopBrowse);
    router.get('/gmadmin/workshop/item', apiAuthMw, routes.gmadmin_workshopItemInfo);
    router.get('/gmadmin/server-address', apiAuthMw, routes.gmadmin_serverAddressGet);
    router.put('/gmadmin/server-address', apiAuthMw, routes.gmadmin_serverAddressSave);
    router.get('/gmadmin/ports/check', apiAuthMw, routes.gmadmin_portCheck);
    router.post('/gmadmin/workshop/:action', apiAuthMw, routes.gmadmin_workshopAction);
    router.get('/gmadmin/plugins', apiAuthMw, routes.gmadmin_pluginsGet);
    router.post('/gmadmin/plugins/upload', apiAuthMw, routes.gmadmin_pluginsUpload);
    router.post('/gmadmin/plugins/:action', apiAuthMw, routes.gmadmin_pluginsAction);
    router.get('/plugins/:id/api/(.*)', apiAuthMw, routes.gmadmin_pluginApi);
    router.post('/plugins/:id/api/(.*)', apiAuthMw, routes.gmadmin_pluginApi);
    router.get('/plugins/:id/page/(.*)', webAuthMw, routes.gmadmin_pluginPage);
    //public addresses of global extensions (payment services call these, no login)
    router.get('/plugins/:id/hook/(.*)', routes.gmadmin_pluginHook);
    router.post('/plugins/:id/hook/(.*)', routes.gmadmin_pluginHook);
    router.get('/gmadmin/app-files/list', apiAuthMw, routes.gmadmin_filesList);
    router.get('/gmadmin/app-files/read', apiAuthMw, routes.gmadmin_filesRead);
    router.get('/gmadmin/app-files/download', webAuthMw, routes.gmadmin_filesDownload);
    router.post('/gmadmin/app-files/upload', apiAuthMw, routes.gmadmin_filesUpload);
    router.post('/gmadmin/app-files/:action', apiAuthMw, routes.gmadmin_filesAction);
    router.get('/gmadmin/files/list', apiAuthMw, routes.gmadmin_filesList);
    router.get('/gmadmin/files/read', apiAuthMw, routes.gmadmin_filesRead);
    router.get('/gmadmin/files/download', webAuthMw, routes.gmadmin_filesDownload);
    router.post('/gmadmin/files/upload', apiAuthMw, routes.gmadmin_filesUpload);
    router.post('/gmadmin/files/:action', apiAuthMw, routes.gmadmin_filesAction);

    //Host routes
    router.get('/host/status', hostAuthMw, routes.host_status);

    //DevDebug routes - no auth
    if (txDevEnv.ENABLED) {
        router.get('/dev/:scope', routes.dev_get);
        router.post('/dev/:scope', routes.dev_post);
    };

    //Insights page mock
    // router.get('/insights', (ctx) => {
    //     return ctx.utils.render('main/insights', { headerTitle: 'Insights' });
    // });

    //Return router
    return router;
};
