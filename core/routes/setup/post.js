import { txEnv } from '@core/globalData';
const modulename = 'WebServer:SetupPost';
import path from 'node:path';
import fse from 'fs-extra';
import fsp from 'node:fs/promises';
import slash from 'slash';
import { Deployer } from '@core/deployer/index';
import got from '@lib/got';
import consoleFactory from '@lib/console';
import recipeParser from '@core/deployer/recipeParser';
import { validateTargetPath } from '@core/deployer/utils';
import { TxConfigState } from '@shared/enums';
const console = consoleFactory(modulename);

//Helper functions
const isUndefined = (x) => (x === undefined);

const getDirectories = (source) => {
    return fse.readdirSync(source, { withFileTypes: true })
        .filter((dirent) => dirent.isDirectory())
        .map((dirent) => dirent.name);
};

const getPotentialServerDataFolders = (source) => {
    try {
        return getDirectories(source)
            .filter((dirent) => getDirectories(path.join(source, dirent)).includes('resources'))
            .map((dirent) => slash(path.join(source, dirent)) + '/');
    } catch (error) {
        console.verbose.warn(`Failed to find server data folder with message: ${error.message}`);
        return [];
    }
};

/*
    NOTE: How forgiving are we:
        - Ignore trailing slashes, as well as fix backslashes
        - Check if its the parent folder
        - Check if its inside the parent folder
        - Check if its inside current folder
        - Check if it contains the string `/resources`, then if its the path up to that string
        - Detect config as `server.cfg` or with wrong extensions inside the Server Data Folder

    FIXME: Also note that this entire file is a bit too messy, please clean it up a bit
*/

/**
 * Handle all the server control actions
 * FIXME: separate into validate.ts, saveDeployer.ts, and saveLocal.ts files
 * FIXME: or maybe postDeployer.ts, and postLocal.ts files
 * @param {import('@modules/WebServer/ctxTypes').AuthedCtx} ctx
 */
/**
 * gmAdmin: recipes shipped with gmAdmin use builtin:<file>.yaml, everything else is downloaded
 */
const getRecipeText = async (recipeURL) => {
    const builtin = /^builtin:([\w.-]+\.ya?ml)$/.exec(recipeURL);
    if (builtin) {
        return await fsp.readFile(path.join(txEnv.txaPath, 'recipes', builtin[1]), 'utf8');
    }
    const text = await got.get({
        url: recipeURL,
        timeout: { request: 4500 }
    }).text();
    if (typeof text !== 'string') throw new Error('This URL did not return a string.');
    return text;
};


export default async function SetupPost(ctx) {
    //Sanity check
    if (isUndefined(ctx.params.action)) {
        return ctx.utils.error(400, 'Invalid Request');
    }
    const action = ctx.params.action;

    //Check permissions
    if (!ctx.admin.testPermission('all_permissions', modulename)) {
        return ctx.send({
            success: false,
            message: 'You need to be the admin master or have all permissions to use the setup page.',
        });
    }

    //Ensure the correct state for the setup page
    if (txManager.configState !== TxConfigState.Setup) {
        return ctx.send({
            success: false,
            refresh: true,
        });
    }

    //Delegate to the specific action functions
    if (action == 'validateRecipeURL') {
        return await handleValidateRecipeURL(ctx);
    } else if (action == 'validateLocalDeployPath') {
        return await handleValidateLocalDeployPath(ctx);
    } else if (action == 'validateLocalDataFolder') {
        return await handleValidateLocalDataFolder(ctx);
    } else if (action == 'validateCFGFile') {
        return await handleValidateCFGFile(ctx);
    } else if (action == 'save' && ctx.request.body.type == 'popular') {
        return await handleSaveDeployerImport(ctx);
    } else if (action == 'save' && ctx.request.body.type == 'remote') {
        return await handleSaveDeployerImport(ctx);
    } else if (action == 'save' && ctx.request.body.type == 'custom') {
        return await handleSaveDeployerCustom(ctx);
    } else if (action == 'save' && ctx.request.body.type == 'local') {
        return await handleSaveLocal(ctx);
    } else {
        return ctx.send({
            success: false,
            message: 'Unknown setup action.',
        });
    }
};


/**
 * Handle Validation of a remote recipe/template URL
 * @param {import('@modules/WebServer/ctxTypes').AuthedCtx} ctx
 */
async function handleValidateRecipeURL(ctx) {
    //Sanity check
    if (isUndefined(ctx.request.body.recipeURL)) {
        return ctx.utils.error(400, 'Invalid Request - missing parameters');
    }
    const recipeURL = ctx.request.body.recipeURL.trim();

    //Make request & validate recipe
    try {
        const recipeText = await getRecipeText(recipeURL);
        const recipe = recipeParser(recipeText);
        return ctx.send({success: true, name: recipe.name});
    } catch (error) {
        return ctx.send({success: false, message: `Recipe error: ${error.message}`});
    }
}


/**
 * Handle Validation of a remote recipe/template URL
 * @param {import('@modules/WebServer/ctxTypes').AuthedCtx} ctx
 */
async function handleValidateLocalDeployPath(ctx) {
    //Sanity check
    if (isUndefined(ctx.request.body.deployPath)) {
        return ctx.utils.error(400, 'Invalid Request - missing parameters');
    }
    const deployPath = slash(path.normalize(ctx.request.body.deployPath.trim()));

    //Perform path checking
    try {
        await validateTargetPath(deployPath); // will throw if invalid
        return ctx.send({success: true, message: 'Path is valid.'});
    } catch (error) {
        return ctx.send({success: false, message: error.message});
    }
}


/**
 * Handle Validation of Local (existing) Server Data Folder
 * @param {import('@modules/WebServer/ctxTypes').AuthedCtx} ctx
 */
async function handleValidateLocalDataFolder(ctx) {
    //Sanity check
    if (isUndefined(ctx.request.body.dataFolder)) {
        return ctx.utils.error(400, 'Invalid Request - missing parameters');
    }
    const dataFolderPath = slash(path.normalize(ctx.request.body.dataFolder.trim() + '/'));

    //gmAdmin: the folder must have srcds_run + garrysmod (the folder SteamCMD installed app 4020 into)
    try {
        const adapter = txCore.gameAdapters.current;
        const folderError = await adapter.validateServerFolder(dataFolderPath);
        if (!folderError) {
            return ctx.send({
                success: true,
                detectedConfig: adapter.defaultCfgPath,
            });
        }
        //Maybe they picked garrysmod/ or a parent folder
        const candidates = [path.join(dataFolderPath, '..')];
        try {
            for (const dirent of await fsp.readdir(dataFolderPath, { withFileTypes: true })) {
                if (dirent.isDirectory()) candidates.push(path.join(dataFolderPath, dirent.name));
            }
        } catch (error) { }
        for (const candidate of candidates) {
            if (!await adapter.validateServerFolder(candidate)) {
                return ctx.send({ success: false, suggestion: slash(path.normalize(candidate)) });
            }
        }
        throw new Error(folderError);
    } catch (error) {
        return ctx.send({success: false, message: error.message});
    }
}


/**
 * Handle Validation of CFG File
 * @param {import('@modules/WebServer/ctxTypes').AuthedCtx} ctx
 */
async function handleValidateCFGFile(ctx) {
    //Sanity check
    if (
        isUndefined(ctx.request.body.dataFolder)
        || isUndefined(ctx.request.body.cfgFile)
    ) {
        return ctx.utils.error(400, 'Invalid Request - missing parameters');
    }

    const dataFolderPath = slash(path.normalize(ctx.request.body.dataFolder.trim()));
    const cfgFilePathNormalized = slash(path.normalize(ctx.request.body.cfgFile.trim()));

    //Validate file (srcds runs server.cfg by itself, it only needs to be inside the server folder)
    try {
        const cfgAbs = path.isAbsolute(cfgFilePathNormalized)
            ? cfgFilePathNormalized
            : path.join(dataFolderPath, cfgFilePathNormalized);
        if (!slash(path.normalize(cfgAbs)).startsWith(slash(path.normalize(dataFolderPath)))) {
            return ctx.send({success: false, message: 'The config file must be inside the server folder.'});
        }
        if (!fse.existsSync(cfgAbs)) {
            await fse.outputFile(cfgAbs, `hostname "${(ctx.request.body.name ?? 'Garry\'s Mod Server').replace(/"/g, '')}"\nsv_lan 0\n`);
        }
        return ctx.send({success: true});
    } catch (error) {
        const message = `Error:\n ${error.message}.`;
        return ctx.send({success: false, message});
    }
}


/**
 * Handle Save settings for local server data imports
 * Actions: sets serverDataPath/cfgPath, starts the server, redirect to live console
 * @param {import('@modules/WebServer/ctxTypes').AuthedCtx} ctx
 */
async function handleSaveLocal(ctx) {
    //Sanity check
    if (
        isUndefined(ctx.request.body.name)
        || isUndefined(ctx.request.body.dataFolder)
        || isUndefined(ctx.request.body.cfgFile)
    ) {
        return ctx.utils.error(400, 'Invalid Request - missing parameters');
    }

    //Prepare body input
    const cfg = {
        name: ctx.request.body.name.trim(),
        dataFolder: slash(path.normalize(ctx.request.body.dataFolder + '/')),
        cfgFile: slash(path.normalize(ctx.request.body.cfgFile)),
    };

    //Validating Server Data Path
    const folderError = await txCore.gameAdapters.current.validateServerFolder(cfg.dataFolder);
    if (folderError) {
        return ctx.send({success: false, message: `<strong>Server folder error:</strong> ${folderError}`});
    }

    //Preparing & saving config
    try {
        txCore.configStore.saveConfigs({
            general: {
                serverName: cfg.name,
            },
            server: {
                dataPath: cfg.dataFolder,
                cfgPath: cfg.cfgFile,
            }
        }, ctx.admin.name);
    } catch (error) {
        console.warn(`[${ctx.admin.name}] Error changing global/fxserver settings via setup stepper.`);
        console.verbose.dir(error);
        return ctx.send({
            type: 'danger',
            markdown: true,
            message: `**Error saving the configuration file:**\n${error.message}`
        });
    }

    //Refreshing config
    txCore.cacheStore.set('deployer:recipe', 'none');

    //Logging
    ctx.admin.logAction('Changing global/fxserver settings via setup stepper.');

    //If running (for some reason), kill it first 
    if (!txCore.fxRunner.isIdle) {
        ctx.admin.logCommand('STOP SERVER');
        await txCore.fxRunner.killServer('new server set up', ctx.admin.name, true);
    }

    //Starting server
    const spawnError = await txCore.fxRunner.spawnServer(false);
    if (spawnError !== null) {
        return ctx.send({success: false, markdown: true, message: spawnError});
    } else {
        return ctx.send({success: true});
    }
}


/**
 * Handle Save settings for remote recipe importing
 * Actions: download recipe, starts deployer
 * @param {import('@modules/WebServer/ctxTypes').AuthedCtx} ctx
 */
async function handleSaveDeployerImport(ctx) {
    //Sanity check
    if (
        isUndefined(ctx.request.body.name)
        || isUndefined(ctx.request.body.isTrustedSource)
        || isUndefined(ctx.request.body.recipeURL)
        || isUndefined(ctx.request.body.targetPath)
        || isUndefined(ctx.request.body.deploymentID)
    ) {
        return ctx.utils.error(400, 'Invalid Request - missing parameters');
    }
    const isTrustedSource = (ctx.request.body.isTrustedSource === 'true');
    const serverName = ctx.request.body.name.trim();
    const recipeURL = ctx.request.body.recipeURL.trim();
    const targetPath = slash(path.normalize(ctx.request.body.targetPath + '/'));
    const deploymentID = ctx.request.body.deploymentID;

    //Get recipe
    let recipeText;
    try {
        recipeText = await getRecipeText(recipeURL);
    } catch (error) {
        return ctx.send({success: false, message: `Recipe download error: ${error.message}`});
    }

    //Preparing & saving config
    try {
        txCore.configStore.saveConfigs({
            general: { serverName },
        }, ctx.admin.name);
    } catch (error) {
        console.warn(`[${ctx.admin.name}] Error changing global settings via setup stepper.`);
        console.verbose.dir(error);
        return ctx.send({
            type: 'danger',
            markdown: true,
            message: `**Error saving the configuration file:** ${error.message}`
        });
    }
    ctx.admin.logAction('Changing global settings via setup stepper and started Deployer.');

    //Start deployer (constructor will validate the recipe)
    try {
        txManager.startDeployer(recipeText, deploymentID, targetPath, isTrustedSource, {serverName});
        txCore.webServer.webSocket.pushRefresh('status');
    } catch (error) {
        return ctx.send({success: false, message: error.message});
    }
    return ctx.send({success: true});
}


/**
 * Handle Save settings for custom recipe
 * Actions: download recipe, starts deployer
 * @param {import('@modules/WebServer/ctxTypes').AuthedCtx} ctx
 */
async function handleSaveDeployerCustom(ctx) {
    //Sanity check
    if (
        isUndefined(ctx.request.body.name)
        || isUndefined(ctx.request.body.targetPath)
        || isUndefined(ctx.request.body.deploymentID)
    ) {
        return ctx.utils.error(400, 'Invalid Request - missing parameters');
    }
    const serverName = ctx.request.body.name.trim();
    const targetPath = slash(path.normalize(ctx.request.body.targetPath + '/'));
    const deploymentID = ctx.request.body.deploymentID;

    //Preparing & saving config
    try {
        txCore.configStore.saveConfigs({
            general: { serverName },
        }, ctx.admin.name);
    } catch (error) {
        console.warn(`[${ctx.admin.name}] Error changing global settings via setup stepper.`);
        console.verbose.dir(error);
        return ctx.send({
            type: 'danger',
            markdown: true,
            message: `**Error saving the configuration file:** ${error.message}`
        });
    }
    ctx.admin.logAction('Changing global settings via setup stepper and started Deployer.');

    //Start deployer (constructor will create the recipe template)
    const customMetaData = {
        author: ctx.admin.name,
        serverName,
    };
    try {
        txManager.startDeployer(false, deploymentID, targetPath, false, customMetaData);
        txCore.webServer.webSocket.pushRefresh('status');
    } catch (error) {
        return ctx.send({success: false, message: error.message});
    }
    return ctx.send({success: true});
}
