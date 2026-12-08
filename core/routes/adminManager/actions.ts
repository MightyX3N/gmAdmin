import { resolveSteamInput } from '@lib/player/steamId';
const modulename = 'WebServer:AdminManagerActions';
import { customAlphabet } from 'nanoid';
import dict49 from 'nanoid-dictionary/nolookalikes';
import got from '@lib/got';
import consts from '@shared/consts';
import consoleFactory from '@lib/console';
import { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { serverContext } from '@lib/serverContext';
import { GLOBAL_ONLY_PERMS } from '@modules/AdminStore';
const console = consoleFactory(modulename);

//Helpers
const nanoid = customAlphabet(dict49, 20);
//NOTE: this desc misses that it should start and end with alphanum or _, and cannot have repeated -_.
const nameRegexDesc = 'up to 20 characters containing only letters, numbers and the characters \`_.-\`';
const cfxHttpReqOptions = {
    timeout: { request: 6000 },
};
type ProviderDataType = { id: string, identifier: string };

/**
 * Which servers the admin gets (null: every server, with the normal permissions).
 * Admins who only have some servers themselves can only give those, with permissions they have there.
 */
const parseServers = (ctx: AuthedCtx, raw: unknown): { servers: Record<string, string[]> | null | undefined, error?: string } => {
    if (raw === undefined) return { servers: undefined };
    const editorServers = ctx.admin.isFullAdmin ? undefined : ctx.admin.serverPermissions;
    if (raw === null) {
        if (editorServers) return { servers: undefined, error: 'You can only give access to the servers you have.' };
        return { servers: null };
    }
    if (typeof raw !== 'object' || Array.isArray(raw)) return { servers: undefined, error: 'Invalid servers.' };
    const known = new Set(serverContext.list().map((srv) => srv.id));
    const out: Record<string, string[]> = {};
    for (const [id, perms] of Object.entries(raw as Record<string, unknown>)) {
        if (!known.has(id) || !Array.isArray(perms)) continue;
        let list = perms.filter((p): p is string => typeof p === 'string' && !GLOBAL_ONLY_PERMS.includes(p));
        if (editorServers) {
            if (!Object.hasOwn(editorServers, id)) return { servers: undefined, error: 'You can only give access to the servers you have.' };
            const denied = list.filter((p) => !editorServers[id].includes(p));
            if (denied.length) return { servers: undefined, error: `You cannot give permissions you do not have: ${denied.join(', ')}` };
        }
        out[id] = [...new Set(list)];
    }
    return { servers: out };
};

/**
 * Returns the output page containing the admins.
 */
export default async function AdminManagerActions(ctx: AuthedCtx) {
    //Sanity check
    if (typeof ctx.params?.action !== 'string') {
        return ctx.utils.error(400, 'Invalid Request');
    }
    const action = ctx.params.action;

    //Check permissions
    if (!ctx.admin.testPermission('manage.admins', modulename)) {
        return ctx.send({
            type: 'danger',
            message: 'You don\'t have permission to execute this action.',
        });
    }

    //Delegate to the specific action handler
    if (action == 'add') {
        return await handleAdd(ctx);
    } else if (action == 'edit') {
        return await handleEdit(ctx);
    } else if (action == 'delete') {
        return await handleDelete(ctx);
    } else {
        return ctx.send({
            type: 'danger',
            message: 'Unknown action.',
        });
    }
};


/**
 * Handle Add
 */
async function handleAdd(ctx: AuthedCtx) {
    //Sanity check
    if (
        typeof ctx.request.body.name !== 'string'
        || typeof ctx.request.body.citizenfxID !== 'string'
        || typeof ctx.request.body.discordID !== 'string'
        || ctx.request.body.permissions === undefined
    ) {
        return ctx.utils.error(400, 'Invalid Request - missing parameters');
    }

    //Prepare and filter variables
    const name = ctx.request.body.name.trim();
    const password = nanoid();
    const citizenfxID = ctx.request.body.citizenfxID.trim();
    const discordID = ctx.request.body.discordID.trim();
    let permissions = (Array.isArray(ctx.request.body.permissions)) ? ctx.request.body.permissions : [];
    permissions = permissions.filter((x: unknown) => typeof x === 'string');
    if (permissions.includes('all_permissions')) permissions = ['all_permissions'];


    //Validate name
    if (!consts.regexValidFivemUsername.test(name)) {
        return ctx.send({ type: 'danger', markdown: true, message: `**Invalid username, it must follow the rule:**\n${nameRegexDesc}` });
    }

    //Validate & translate the Steam ID (kept in the 'citizenfx' provider slot, see AdminStore)
    let citizenfxData: ProviderDataType | false = false;
    if (citizenfxID.length) {
        try {
            citizenfxData = await resolveSteamInput(citizenfxID);
        } catch (error) {
            return ctx.send({ type: 'danger', message: (error as Error).message });
        }
    }

    //Validate Discord ID
    let discordData: ProviderDataType | false = false;
    if (discordID.length) {
        if (!consts.validIdentifierParts.discord.test(discordID)) {
            return ctx.send({ type: 'danger', message: 'Invalid Discord ID' });
        }
        discordData = {
            id: discordID,
            identifier: `discord:${discordID}`,
        };
    }

    //Check for privilege escalation
    if (!ctx.admin.isFullAdmin) {
        const deniedPerms = permissions.filter((x: string) => !ctx.admin.globalPermissions.includes(x));
        if (deniedPerms.length) {
            return ctx.send({
                type: 'danger',
                message: `You cannot give permissions you do not have:<br>${deniedPerms.join(', ')}`,
            });
        }
    }

    //Servers: admins who only have some servers make admins for those servers only
    const parsedServers = parseServers(ctx, ctx.request.body.servers);
    if (parsedServers.error) return ctx.send({ type: 'danger', message: parsedServers.error });
    let servers = parsedServers.servers;
    if (servers === undefined && !ctx.admin.isFullAdmin && ctx.admin.serverPermissions) servers = {};
    if (servers && !permissions.includes('all_permissions')) {
        permissions = permissions.filter((x: string) => GLOBAL_ONLY_PERMS.includes(x));
    }

    //List changes
    const changes = {
        cfxId: citizenfxData ? citizenfxData.identifier : undefined,
        discordId: discordData ? discordData.identifier : undefined,
        permissions: permissions,
        servers: servers ?? undefined,
    };

    //Add admin and give output
    try {
        await txCore.adminStore.addAdmin(name, citizenfxData, discordData, password, permissions, servers ?? undefined);
        ctx.admin.logAction(`Adding user '${name}' with ${JSON.stringify(changes)}`);
        return ctx.send({ type: 'showPassword', password });
    } catch (error) {
        return ctx.send({ type: 'danger', message: (error as Error).message });
    }
}


/**
 * Handle Edit
 */
async function handleEdit(ctx: AuthedCtx) {
    //Sanity check
    if (
        typeof ctx.request.body.name !== 'string'
        || typeof ctx.request.body.citizenfxID !== 'string'
        || typeof ctx.request.body.discordID !== 'string'
        || ctx.request.body.permissions === undefined
    ) {
        return ctx.utils.error(400, 'Invalid Request - missing parameters');
    }

    //Prepare and filter variables
    const name = ctx.request.body.name.trim();
    const citizenfxID = ctx.request.body.citizenfxID.trim();
    const discordID = ctx.request.body.discordID.trim();

    //Check if editing himself
    if (ctx.admin.name.toLowerCase() === name.toLowerCase()) {
        return ctx.send({ type: 'danger', message: '(ERR0) You cannot edit yourself.' });
    }

    //Validate & translate permissions
    let permissions: string[] = [];
    if (Array.isArray(ctx.request.body.permissions)) {
        permissions = ctx.request.body.permissions.filter((x: unknown) => typeof x === 'string');
        if (permissions.includes('all_permissions')) {
            permissions = ['all_permissions'];
        }
    }

    //Validate & translate the Steam ID (kept in the 'citizenfx' provider slot, see AdminStore)
    let citizenfxData: ProviderDataType | false = false;
    if (citizenfxID.length) {
        try {
            citizenfxData = await resolveSteamInput(citizenfxID);
        } catch (error) {
            return ctx.send({ type: 'danger', message: (error as Error).message });
        }
    }

    //Validate Discord ID
    //FIXME: you cannot remove a discord id by erasing from the field
    let discordData: ProviderDataType | false = false;
    if (discordID.length) {
        if (!consts.validIdentifierParts.discord.test(discordID)) {
            return ctx.send({ type: 'danger', message: 'Invalid Discord ID' });
        }
        discordData = {
            id: discordID,
            identifier: `discord:${discordID}`,
        };
    }

    //Check if admin exists
    const admin = txCore.adminStore.getAdminByName(name);
    if (!admin) return ctx.send({ type: 'danger', message: 'Admin not found.' });
    const changes0: string[] = [];

    //Check if editing an master admin
    if (!ctx.admin.isMaster && admin.master) {
        return ctx.send({ type: 'danger', message: 'You cannot edit an admin master.' });
    }

    //Check for privilege escalation
    if (permissions && !ctx.admin.isFullAdmin) {
        const deniedPerms = permissions.filter((x: string) => !ctx.admin.globalPermissions.includes(x));
        if (deniedPerms.length) {
            return ctx.send({
                type: 'danger',
                message: `You cannot give permissions you do not have:<br>${deniedPerms.join(', ')}`,
            });
        }
    }

    //Servers (undefined: unchanged)
    const parsedServers = parseServers(ctx, ctx.request.body.servers);
    if (parsedServers.error) return ctx.send({ type: 'danger', message: parsedServers.error });
    const servers = parsedServers.servers;
    const willBePerServer = servers !== undefined ? servers !== null : !!admin.servers;
    if (willBePerServer && !permissions.includes('all_permissions')) {
        permissions = permissions.filter((x: string) => GLOBAL_ONLY_PERMS.includes(x));
    }
    //admins who only have some servers can't change access to servers they don't have
    if (!ctx.admin.isFullAdmin && ctx.admin.serverPermissions && admin.servers && servers) {
        for (const [id, perms] of Object.entries(admin.servers as Record<string, string[]>)) {
            if (!Object.hasOwn(ctx.admin.serverPermissions, id)) servers[id] = perms;
        }
    }

    //List changes
    if (servers !== undefined && JSON.stringify(servers) !== JSON.stringify(admin.servers ?? null)) {
        changes0.push(servers === null ? 'Now has every server.' : `Servers: ${JSON.stringify(servers)}.`);
    }
    const permsAdded = permissions.filter((x: string) => !admin.permissions.includes(x));
    const permsRemoved = admin.permissions.filter((x: string) => !permissions.includes(x));
    const changes: string[] = changes0;
    if (permsAdded.includes('all_permissions')) {
        changes.push('Added all permissions.');
    } else {
        if (permsAdded.length) {
            changes.push(`Added permissions: ${JSON.stringify(permsAdded)}.`);
        }
        if (permsRemoved.length) {
            changes.push(`Removed permissions: ${JSON.stringify(permsRemoved)}.`);
        }
    }
    const prevCfxId = admin.providers?.citizenfx?.identifier;
    if (!prevCfxId && citizenfxData) {
        changes.push(`Added Cfx.re ID: ${citizenfxData.identifier}.`);
    } else if (prevCfxId && !citizenfxData) {
        changes.push(`Removed Cfx.re ID: ${prevCfxId}.`);
    } else if (prevCfxId && citizenfxData && prevCfxId !== citizenfxData.identifier) {
        changes.push(`Changed Cfx.re ID from ${prevCfxId} to ${citizenfxData.identifier}.`);
    }
    const prevDiscordId = admin.providers?.discord?.identifier;
    if (!prevDiscordId && discordData) {
        changes.push(`Added Discord ID: ${discordData.identifier}.`);
    } else if (prevDiscordId && !discordData) {
        changes.push(`Removed Discord ID: ${prevDiscordId}.`);
    } else if (prevDiscordId && discordData && prevDiscordId !== discordData.identifier) {
        changes.push(`Changed Discord ID from ${prevDiscordId} to ${discordData.identifier}.`);
    }

    //Add admin and give output
    try {
        let logMessage = `Editing user '${name}'`;
        if (changes.length) {
            logMessage += `: ${changes.join(' ')}`;
        } else {
            logMessage += '. No changes were made.';
        }
        await txCore.adminStore.editAdmin(name, null, citizenfxData, discordData, permissions, servers);
        ctx.admin.logAction(logMessage);
        return ctx.send({ type: 'success', refresh: true });
    } catch (error) {
        return ctx.send({ type: 'danger', message: (error as Error).message });
    }
}


/**
 * Handle Delete
 */
async function handleDelete(ctx: AuthedCtx) {
    //Sanity check
    if (typeof ctx.request.body.name !== 'string') {
        return ctx.utils.error(400, 'Invalid Request - missing parameters');
    }
    const name = ctx.request.body.name.trim();

    //Check if deleting himself
    if (ctx.admin.name.toLowerCase() === name.toLowerCase()) {
        return ctx.send({ type: 'danger', message: "You can't delete yourself." });
    }

    //Check if admin exists
    const admin = txCore.adminStore.getAdminByName(name);
    if (!admin) return ctx.send({ type: 'danger', message: 'Admin not found.' });

    //Check if editing an master admin
    if (admin.master) {
        return ctx.send({ type: 'danger', message: 'You cannot delete an admin master.' });
    }

    //Delete admin and give output
    try {
        await txCore.adminStore.deleteAdmin(name);
        ctx.admin.logAction(`Deleting user '${name}'.`);
        return ctx.send({ type: 'success', refresh: true });
    } catch (error) {
        return ctx.send({ type: 'danger', message: (error as Error).message });
    }
}
