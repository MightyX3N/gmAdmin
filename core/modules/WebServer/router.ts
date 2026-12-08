import { txDevEnv } from '@core/globalData';
import Router from '@koa/router';
import KoaRateLimit from 'koa-ratelimit';

import * as routes from '@routes/index';
import { apiAuthMw, hostAuthMw, intercomAuthMw, webAuthMw } from './middlewares/authMws';


/**
 * Router factory
 */
export default () => {
    const router = new Router();
    const authLimiter = KoaRateLimit({
        driver: 'memory',
        db: new Map(),
        duration: txConfig.webServer.limiterMinutes * 60 * 1000, // 15 minutes
        errorMessage: JSON.stringify({
            //Duplicated to maintain compatibility with all auth api routes
            error: `Too many attempts. Blocked for ${txConfig.webServer.limiterMinutes} minutes.`,
            errorTitle: 'Too many attempts.',
            errorMessage: `Blocked for ${txConfig.webServer.limiterMinutes} minutes.`,
        }),
        max: txConfig.webServer.limiterAttempts,
        disableHeader: true,
        id: (ctx: any) => ctx.txVars.realIP,
    });

    //Rendered Pages
    router.get('/legacy/adminManager', webAuthMw, routes.adminManager_page);
    router.get('/legacy/cfgEditor', webAuthMw, routes.cfgEditor_page);
    router.get('/legacy/masterActions', webAuthMw, routes.masterActions_page);
    router.get('/legacy/resources', webAuthMw, routes.resources);
    router.get('/legacy/serverLog', webAuthMw, routes.serverLog);
    // FIXME:NEXT:UPDATE rename route handler
    router.get('/legacy/allowlist', webAuthMw, routes.whitelist_page);
    router.get('/legacy/setup', webAuthMw, routes.setup_get);
    router.get('/legacy/deployer', webAuthMw, routes.deployer_stepper);

    //Authentication
    router.get('/auth/self', apiAuthMw, routes.auth_self);
    router.post('/auth/password', authLimiter, routes.auth_verifyPassword);
    router.get('/auth/signup', routes.auth_signupInfo);
    router.post('/auth/signup', authLimiter, routes.auth_signupSave);
    router.post('/auth/logout', authLimiter, routes.auth_logout);
    router.post('/auth/addMaster/pin', authLimiter, routes.auth_addMasterPin);
    router.post('/auth/addMaster/callback', authLimiter, routes.auth_addMasterCallback);
    router.post('/auth/addMaster/save', authLimiter, routes.auth_addMasterSave);
    router.get('/auth/cfxre/redirect', authLimiter, routes.auth_providerRedirect);
    router.post('/auth/cfxre/callback', authLimiter, routes.auth_providerCallback);
    router.post('/auth/changePassword', apiAuthMw, routes.auth_changePassword);
    router.get('/auth/getIdentifiers', apiAuthMw, routes.auth_getIdentifiers);
    router.post('/auth/changeIdentifiers', apiAuthMw, routes.auth_changeIdentifiers);

    //Admin Manager
    router.post('/adminManager/getModal/:modalType', webAuthMw, routes.adminManager_getModal);
    router.post('/adminManager/:action', apiAuthMw, routes.adminManager_actions);

    //Settings
    router.post('/setup/:action', apiAuthMw, routes.setup_post);
    router.get('/deployer/status', apiAuthMw, routes.deployer_status);
    router.post('/deployer/recipe/:action', apiAuthMw, routes.deployer_actions);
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
    router.post('/gmadmin/servers/add', apiAuthMw, routes.gmadmin_serversAdd);
    router.post('/gmadmin/servers/:id/remove', apiAuthMw, routes.gmadmin_serversRemove);
    router.get('/gmadmin/node-server', apiAuthMw, routes.gmadmin_nodeServerGet);
    router.get('/gmadmin/admins', apiAuthMw, routes.gmadmin_adminsList);
    router.get('/gmadmin/content', apiAuthMw, routes.gmadmin_contentInfo);
    router.get('/gmadmin/content/search', apiAuthMw, routes.gmadmin_contentSearch);
    router.post('/gmadmin/content/install', apiAuthMw, routes.gmadmin_contentInstall);
    router.post('/gmadmin/content/remove', apiAuthMw, routes.gmadmin_contentRemove);
    router.post('/gmadmin/admins/hosting', apiAuthMw, routes.gmadmin_adminHostingSet);
    router.get('/gmadmin/account', apiAuthMw, routes.gmadmin_accountGet);
    router.post('/gmadmin/account/api-keys', apiAuthMw, routes.gmadmin_accountApiKeyAdd);
    router.post('/gmadmin/account/api-keys/:id/delete', apiAuthMw, routes.gmadmin_accountApiKeyDelete);
    router.post('/gmadmin/node-server', apiAuthMw, routes.gmadmin_nodeServerUpdate);
    router.post('/gmadmin/node-server/reinstall', apiAuthMw, routes.gmadmin_nodeServerReinstall);
    router.get('/gmadmin/game', apiAuthMw, routes.gmadmin_gameGet);
    router.post('/gmadmin/game', apiAuthMw, routes.gmadmin_gameSave);
    router.get('/gmadmin/serverUpdate', apiAuthMw, routes.gmadmin_serverUpdateGet);
    router.post('/gmadmin/serverUpdate', apiAuthMw, routes.gmadmin_serverUpdatePost);
    router.get('/gmadmin/addons', apiAuthMw, routes.gmadmin_addonsGet);
    router.post('/gmadmin/addons/:action', apiAuthMw, routes.gmadmin_addonsAction);
    router.get('/gmadmin/workshop', apiAuthMw, routes.gmadmin_workshopGet);
    router.get('/gmadmin/workshop/collection', apiAuthMw, routes.gmadmin_workshopCollectionGet);
    router.post('/gmadmin/workshop/:action', apiAuthMw, routes.gmadmin_workshopAction);
    router.get('/gmadmin/plugins', apiAuthMw, routes.gmadmin_pluginsGet);
    router.post('/gmadmin/plugins/:action', apiAuthMw, routes.gmadmin_pluginsAction);
    router.get('/plugins/:id/api/(.*)', apiAuthMw, routes.gmadmin_pluginApi);
    router.post('/plugins/:id/api/(.*)', apiAuthMw, routes.gmadmin_pluginApi);
    router.get('/plugins/:id/page/(.*)', webAuthMw, routes.gmadmin_pluginPage);
    router.get('/legacy/recipes/index.json', webAuthMw, routes.gmadmin_recipesIndex);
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
