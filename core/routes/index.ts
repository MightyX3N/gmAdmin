export { serverAddressGet as gmadmin_serverAddressGet, serverAddressSave as gmadmin_serverAddressSave, portCheck as gmadmin_portCheck } from './gmadmin/serverAddress';
export { default as diagnostics_sendReport } from './diagnostics/sendReport';
export { default as diagnostics_getDiagnostics } from './diagnostics/getDiagnostics';
export { default as intercom } from './intercom.js';
export { default as resources } from './resources.js';
export { default as perfChart } from './perfChart';
export { default as playerDrops } from './playerDrops';
export { default as systemLogs } from './systemLogs';

export { setupInfo as auth_setupInfo, setupSave as auth_setupSave } from './authentication/setup';
export { default as auth_providerRedirect } from './authentication/providerRedirect';
export { default as auth_providerCallback } from './authentication/providerCallback';
export { default as auth_verifyPassword } from './authentication/verifyPassword';
export { default as auth_changePassword } from './authentication/changePassword';
export { default as auth_self } from './authentication/self';
export { default as auth_logout } from './authentication/logout';
export { default as auth_getIdentifiers } from './authentication/getIdentifiers';
export { default as auth_changeIdentifiers } from './authentication/changeIdentifiers';

export { default as adminManager_page } from './adminManager/page.js';
export { default as adminManager_getModal } from './adminManager/getModal';
export { default as adminManager_actions } from './adminManager/actions';

export { default as cfgEditor_page } from './cfgEditor/get';
export { default as cfgEditor_save } from './cfgEditor/save';


//FIXME join bantemplates with settings
export { default as settings_getConfigs } from './settings/getConfigs';
export { default as settings_saveConfigs } from './settings/saveConfigs';
export { default as settings_getBanTemplates } from './banTemplates/getBanTemplates';
export { default as settings_saveBanTemplates } from './banTemplates/saveBanTemplates';
export { default as settings_resetServerDataPath } from './settings/resetServerDataPath';

export { default as masterActions_page } from './masterActions/page';
export { default as masterActions_getBackup } from './masterActions/getBackup';
export { default as masterActions_actions } from './masterActions/actions';


export { default as fxserver_commands } from './fxserver/commands';
export { default as fxserver_controls } from './fxserver/controls';
export { default as fxserver_downloadLog } from './fxserver/downloadLog';
export { default as fxserver_schedule } from './fxserver/schedule';

export { default as history_stats } from './history/stats';
export { default as history_search } from './history/search';
export { default as history_actionModal } from './history/actionModal';
export { default as history_actions } from './history/actions.js';

export { default as player_stats } from './player/stats';
export { default as player_search } from './player/search';
export { default as player_modal } from './player/modal';
export { default as player_actions } from './player/actions';
export { default as player_checkJoin } from './player/checkJoin';

export { default as whitelist_page } from './whitelist/page';
export { default as whitelist_list } from './whitelist/list';
export { default as whitelist_actions } from './whitelist/actions';

export { default as advanced_runCommand } from './advanced/runCommand';

//FIXME: reorganizar TODAS rotas de logs, incluindo listagem e download
export { default as serverLog } from './serverLog.js';
export { default as serverLogPartial } from './serverLogPartial.js';

export { default as host_status } from './hostStatus';

export {
    get as dev_get,
    post as dev_post,
} from './devDebug.js';

export {
    gameGet as gmadmin_gameGet,
    gameSave as gmadmin_gameSave,
    serverUpdateGet as gmadmin_serverUpdateGet,
    serverUpdatePost as gmadmin_serverUpdatePost,
    addonsGet as gmadmin_addonsGet,
    addonsAction as gmadmin_addonsAction,
    workshopGet as gmadmin_workshopGet,
    workshopCollectionGet as gmadmin_workshopCollectionGet,
    workshopBrowse as gmadmin_workshopBrowse,
    workshopItemInfo as gmadmin_workshopItemInfo,
    workshopAction as gmadmin_workshopAction,
    pluginsGet as gmadmin_pluginsGet,
    pluginsAction as gmadmin_pluginsAction,
    pluginApi as gmadmin_pluginApi,
    pluginHook as gmadmin_pluginHook,
    pluginPage as gmadmin_pluginPage,
} from './gmadmin/index';
export {
    serversList as gmadmin_serversList,
    serversAdd as gmadmin_serversAdd,
    serversRemove as gmadmin_serversRemove,
    welcomeGet as gmadmin_welcomeGet,
    welcomeDone as gmadmin_welcomeDone,
    recipesList as gmadmin_recipesList,
    sharedFoldersList as gmadmin_sharedFoldersList,
    serverHistoryGet as gmadmin_serverHistory,
} from './gmadmin/servers';
export {
    nodeServerGet as gmadmin_nodeServerGet,
    nodeServerUpdate as gmadmin_nodeServerUpdate,
    nodeServerReinstall as gmadmin_nodeServerReinstall,
    nodeServerMove as gmadmin_nodeServerMove,
} from './gmadmin/nodeServer';
export { adminsList as gmadmin_adminsList } from './gmadmin/admins';
export {
    contentInfo as gmadmin_contentInfo,
    contentSearch as gmadmin_contentSearch,
    contentInstall as gmadmin_contentInstall,
    contentRemove as gmadmin_contentRemove,
} from './gmadmin/content';
export { signupInfo as auth_signupInfo, signupSave as auth_signupSave } from './authentication/signup';
export {
    accountGet as gmadmin_accountGet,
    accountApiKeyAdd as gmadmin_accountApiKeyAdd,
    accountApiKeyDelete as gmadmin_accountApiKeyDelete,
    adminHostingSet as gmadmin_adminHostingSet,
    adminEmailSet as gmadmin_adminEmailSet,
} from './gmadmin/account';
export {
    filesList as gmadmin_filesList,
    filesRead as gmadmin_filesRead,
    filesDownload as gmadmin_filesDownload,
    filesUpload as gmadmin_filesUpload,
    filesAction as gmadmin_filesAction,
} from './gmadmin/files';
export {
    sourcesGet as gmadmin_sourcesGet,
    sourcesSet as gmadmin_sourcesSet,
    listGet as gmadmin_listGet,
    listAction as gmadmin_listAction,
} from './gmadmin/playerLists';
export { serverAdminsGet as gmadmin_serverAdminsGet, serverAdminsSave as gmadmin_serverAdminsSave } from './gmadmin/serverAdmins';
export { restartsGet as gmadmin_restartsGet, restartsSave as gmadmin_restartsSave } from './gmadmin/restarts';
export { dashboardGet as gmadmin_dashboardGet } from './gmadmin/dashboard';
export {
    billingGet as gmadmin_billingGet,
    plansGet as gmadmin_plansGet,
    shopGet as gmadmin_shopGet,
    shopQuote as gmadmin_shopQuote,
    shopCheckout as gmadmin_shopCheckout,
    shopPack as gmadmin_shopPack,
    shopChangeQuote as gmadmin_shopChangeQuote,
    shopChange as gmadmin_shopChange,
    shopCancel as gmadmin_shopCancel,
    shopPayNow as gmadmin_shopPayNow,
    shopPortal as gmadmin_shopPortal,
    sharesGet as gmadmin_sharesGet,
    sharesInvite as gmadmin_sharesInvite,
    sharesEdit as gmadmin_sharesEdit,
    sharesAccept as gmadmin_sharesAccept,
    sharesRemove as gmadmin_sharesRemove,
    accountEmail as gmadmin_accountEmail,
    accountEmailCheck as gmadmin_accountEmailCheck,
    emailCheckLink as auth_emailCheckLink,
} from './gmadmin/billing';
export {
    poolsGet as gmadmin_poolsGet,
    poolPortsGet as gmadmin_poolPortsGet,
    poolPortSet as gmadmin_poolPortSet,
    poolLocationGet as gmadmin_poolLocationGet,
    poolMove as gmadmin_poolMove,
    poolRename as gmadmin_poolRename,
    poolRecipesGet as gmadmin_poolRecipesGet,
    poolRecipeRun as gmadmin_poolRecipeRun,
    poolRecipeRunGet as gmadmin_poolRecipeRunGet,
    poolRecipeRetry as gmadmin_poolRecipeRetry,
    transfersStart as gmadmin_transfersStart,
    transfersAccept as gmadmin_transfersAccept,
    transfersDrop as gmadmin_transfersDrop,
    transfersCheck as gmadmin_transfersCheck,
} from './gmadmin/pools';
export { hostServersGet as gmadmin_hostServersGet, hostServersAdopt as gmadmin_hostServersAdopt } from './gmadmin/hostServers';
export { pluginsUpload as gmadmin_pluginsUpload } from './gmadmin/index';
export { discordRedirect as auth_discordRedirect, discordCallback as auth_discordCallback } from './authentication/discord';
export {
    storeList as gmadmin_storeList,
    storeApp as gmadmin_storeApp,
    storeIcon as gmadmin_storeIcon,
    composeCheck as gmadmin_composeCheck,
    appInstall as gmadmin_appInstall,
    readyApps as gmadmin_readyApps,
    appPorts as gmadmin_appPorts,
    ownAppSet as gmadmin_ownAppSet,
    ownAppAdd as gmadmin_ownAppAdd,
    ownAppGet as gmadmin_ownAppGet,
    appGet as gmadmin_appGet,
    appStats as gmadmin_appStats,
    appStart as gmadmin_appStart,
    appSetupRetry as gmadmin_appSetupRetry,
    appDatabaseInfo as gmadmin_appDatabaseInfo,
    appDatabaseClose as gmadmin_appDatabaseClose,
    appDatabasePages as gmadmin_appDatabasePages,
    appStop as gmadmin_appStop,
    appRestart as gmadmin_appRestart,
    appLogs as gmadmin_appLogs,
    appConsoleRun as gmadmin_appConsoleRun,
    appHistoryGet as gmadmin_appHistoryGet,
    appPlayersGet as gmadmin_appPlayersGet,
    appPlayersSettings as gmadmin_appPlayersSettings,
    appAllowAdd as gmadmin_appAllowAdd,
    appAllowRemove as gmadmin_appAllowRemove,
    appBanAdd as gmadmin_appBanAdd,
    appBanRevoke as gmadmin_appBanRevoke,
    appPlayersKey as gmadmin_appPlayersKey,
    appDiscordGet as gmadmin_appDiscordGet,
    appDiscordSet as gmadmin_appDiscordSet,
    appOpen as gmadmin_appOpen,
    appNet as gmadmin_appNet,
    appLan as gmadmin_appLan,
    appMain as gmadmin_appMain,
    appGpu as gmadmin_appGpu,
    appFolders as gmadmin_appFolders,
    appUpdate as gmadmin_appUpdate,
    appCheck as gmadmin_appCheck,
    appUndo as gmadmin_appUndo,
    appDropUndo as gmadmin_appDropUndo,
    appBackups as gmadmin_appBackups,
    appBackupMake as gmadmin_appBackupMake,
    appBackupAuto as gmadmin_appBackupAuto,
    appBackupRestore as gmadmin_appBackupRestore,
    appBackupDelete as gmadmin_appBackupDelete,
    appJob as gmadmin_appJob,
    appComposeGet as gmadmin_appComposeGet,
    appComposeSave as gmadmin_appComposeSave,
    appRename as gmadmin_appRename,
    appMove as gmadmin_appMove,
    appRemove as gmadmin_appRemove,
    appAdminsGet as gmadmin_appAdminsGet,
    appAdminsSave as gmadmin_appAdminsSave,
    folderRoots as gmadmin_folderRoots,
    folderList as gmadmin_folderList,
    folderMake as gmadmin_folderMake,
    storeForAccounts as gmadmin_storeForAccounts,
    appBackupDownload as gmadmin_appBackupDownload,
    appBuilds as gmadmin_appBuilds,
} from './gmadmin/apps';
export {
    agentMachines as gmadmin_agentMachines,
    nasGet as gmadmin_nasGet,
    nasDiscover as gmadmin_nasDiscover,
    nasList as gmadmin_nasList,
    nasAdd as gmadmin_nasAdd,
    nasRemove as gmadmin_nasRemove,
    nasReconnect as gmadmin_nasReconnect,
    nasLogin as gmadmin_nasLogin,
    nasFilesNas as gmadmin_nasFilesNas,
    backupsGet as gmadmin_backupsGet,
    backupsPlan as gmadmin_backupsPlan,
    backupsRun as gmadmin_backupsRun,
    backupsDelete as gmadmin_backupsDelete,
    backupsInstall as gmadmin_backupsInstall,
    sharingGet as gmadmin_sharingGet,
    sharingClaim as gmadmin_sharingClaim,
    sharingClaimPoll as gmadmin_sharingClaimPoll,
    sharingKey as gmadmin_sharingKey,
    sharingUnlink as gmadmin_sharingUnlink,
    sharingRefresh as gmadmin_sharingRefresh,
    sharingPort as gmadmin_sharingPort,
    sharingRemove as gmadmin_sharingRemove,
    routerGet as gmadmin_routerGet,
    routerForward as gmadmin_routerForward,
    routerUnforward as gmadmin_routerUnforward,
    zeroosGet as gmadmin_zeroosGet,
    zeroosTakeOver as gmadmin_zeroosTakeOver,
    zeroosBackups as gmadmin_zeroosBackups,
    zeroosBackupInstall as gmadmin_zeroosBackupInstall,
} from './gmadmin/homeServer';
export {
    assistantInfo as gmadmin_assistantInfo,
    assistantAsk as gmadmin_assistantAsk,
    assistantJob as gmadmin_assistantJob,
    assistantRun as gmadmin_assistantRun,
    assistantNo as gmadmin_assistantNo,
    assistantStop as gmadmin_assistantStop,
    assistantSettingsGet as gmadmin_assistantSettingsGet,
    assistantSettingsSave as gmadmin_assistantSettingsSave,
    assistantModels as gmadmin_assistantModels,
    assistantTest as gmadmin_assistantTest,
    assistantOllamaGet as gmadmin_assistantOllamaGet,
    assistantOllamaInstall as gmadmin_assistantOllamaInstall,
    assistantOllamaPull as gmadmin_assistantOllamaPull,
} from './gmadmin/assistant';
export { steamLinkInfo as auth_steamLinkInfo, steamLinkStart as auth_steamLinkStart, steamLinkCallback as auth_steamLinkCallback, steamUnlink as auth_steamUnlink } from './authentication/steamLink';
export { agentInfo as gmadmin_agentInfo, agentInstall as gmadmin_agentInstall } from './gmadmin/agentInstall';
export {
    databasesGet as gmadmin_databasesGet,
    databasesInstall as gmadmin_databasesInstall,
    databasesNew as gmadmin_databasesNew,
    databaseDetailsGet as gmadmin_databaseDetailsGet,
    databasePassword as gmadmin_databasePassword,
    databaseDelete as gmadmin_databaseDelete,
} from './gmadmin/databases';
export { iconGet as gmadmin_iconGet, iconSet as gmadmin_iconSet } from './gmadmin/icons';
export { prefsGet as gmadmin_prefsGet, prefsSet as gmadmin_prefsSet } from './gmadmin/account';
