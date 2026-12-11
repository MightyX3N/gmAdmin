const modulename = 'WebServer:AuthLogic';
import { recordHistory } from '@modules/Hosting/serverHistory';
import { z } from "zod";
import { txEnv } from '@core/globalData';
import consoleFactory from '@lib/console';
import type { SessToolsType } from "./middlewares/sessionMws";
import { ReactAuthDataType } from "@shared/authApiTypes";
import { serverContext } from '@lib/serverContext';
import { GLOBAL_ONLY_PERMS } from '@modules/AdminStore';
import { steamPictureOf } from '@modules/Hosting/steamPictures';
import { ingameAdminOf, LEVEL_PERMS } from '@modules/Hosting/builtinLists';
import { effectiveOfName } from '@modules/Hosting/roles';
const console = consoleFactory(modulename);


/**
 * Admin class to be used as ctx.admin
 */
export class AuthedAdmin {
    public readonly name: string;
    public readonly isMaster: boolean;
    /** Permissions on every server (or only the gmAdmin-wide ones, for admins with per-server permissions) */
    public readonly globalPermissions: string[];
    /** Only these servers, each with its own permissions (undefined: the same permissions on every server) */
    public readonly serverPermissions?: Record<string, string[]>;
    public readonly isTempPassword: boolean;
    public readonly profilePicture: string | undefined;
    public readonly csrfToken?: string;
    /** What its roles give on every server (Host area → Roles) */
    public readonly rolePermissions: string[];

    constructor(vaultAdmin: any, csrfToken?: string) {
        this.name = vaultAdmin.name;
        this.isMaster = vaultAdmin.master;
        const own: string[] = Array.isArray(vaultAdmin.permissions) ? vaultAdmin.permissions : [];
        //its roles: parts of the host area (or all of it), and permissions on every server
        let roles: { global: string[], every: string[] } | null = null;
        try { roles = effectiveOfName(vaultAdmin.name); } catch { }
        this.globalPermissions = [...new Set([...own, ...(roles?.global ?? [])])];
        this.rolePermissions = roles?.every ?? [];
        if (vaultAdmin.servers && typeof vaultAdmin.servers === 'object') this.serverPermissions = vaultAdmin.servers;
        this.isTempPassword = (typeof vaultAdmin.password_temporary !== 'undefined');
        this.csrfToken = csrfToken;

        //the picture of the admin's Steam account (linked, or typed in Your account)
        const steamPic = steamPictureOf(vaultAdmin.name, vaultAdmin.providers?.citizenfx?.identifier);
        const cachedPfp = txCore.cacheStore.get(`admin:picture:${vaultAdmin.name}`);
        this.profilePicture = steamPic ?? (typeof cachedPfp === 'string' ? cachedPfp : undefined);
    }

    /** Full admins (master or all permissions) manage gmAdmin itself: servers, nodes, admins... */
    public get isFullAdmin() {
        return this.isMaster || this.globalPermissions.includes('all_permissions');
    }

    /** If this admin can see a server at all */
    public canAccessServer(serverId: string | undefined) {
        if (this.isFullAdmin) return true;
        //a role with permissions on every server
        if (this.rolePermissions.length) return true;
        //the same permissions on every server: only when there are permissions for servers at all (an account with none
        //sees no servers, instead of every server with nothing to do on it)
        if (!this.serverPermissions) return this.globalPermissions.some((p) => !GLOBAL_ONLY_PERMS.includes(p));
        return !!serverId && Object.hasOwn(this.serverPermissions, serverId);
    }

    /** The servers this admin can see (undefined: all of them) */
    public get accessibleServerIds() {
        if (this.isFullAdmin || this.rolePermissions.length) return undefined;
        if (!this.serverPermissions) return this.globalPermissions.some((p) => !GLOBAL_ONLY_PERMS.includes(p)) ? undefined : [];
        return Object.keys(this.serverPermissions);
    }

    /**
     * Permissions on the server this request is for
     */
    public get permissions(): string[] {
        if (this.isFullAdmin) return this.globalPermissions;
        if (!this.serverPermissions) return [...new Set([...this.globalPermissions, ...this.rolePermissions])];
        const global = this.globalPermissions.filter((p) => GLOBAL_ONLY_PERMS.includes(p));
        const srvId = serverContext.current()?.id;
        const onServer = srvId ? this.serverPermissions[srvId] ?? [] : [];
        return [...new Set([...global, ...onServer, ...this.rolePermissions])];
    }

    /** A part of the host area (Host area → Roles): full admins have every part */
    public hostCan(perm: string) {
        return this.isFullAdmin || this.globalPermissions.includes(perm);
    }

    /**
     * Logs an action to the console and the action logger
     */
    /** set while the assistant does something for this admin (after they said "Do it"): the log says so */
    public viaAssistant = false;

    public logAction(action: string): void {
        txCore.logger.admin.write(this.name, this.viaAssistant ? `${action} (with the assistant)` : action);
        recordHistory(this.name, action, { assistant: this.viaAssistant });
    };

    /**
     * Logs a command to the console and the action logger
     */
    public logCommand(data: string): void {
        txCore.logger.admin.write(this.name, data, 'command');
        if (this.viaAssistant) txCore.logger.admin.writeSystem(this.name, '(that command was sent with the assistant)');
        recordHistory(this.name, data, { command: true, assistant: this.viaAssistant });
    };

    /**
     * Returns if admin has permission or not - no message is printed
     */
    hasPermission(perm: string): boolean {
        try {
            if (perm === 'master') {
                return this.isMaster;
            }
            return (
                this.isMaster
                || this.permissions.includes('all_permissions')
                || this.permissions.includes(perm)
            );
        } catch (error) {
            console.verbose.warn(`Error validating permission '${perm}' denied.`);
            return false;
        }
    }

    /**
     * Test for a permission and prints warn if test fails and verbose
     */
    testPermission(perm: string, fromCtx: string): boolean {
        if (!this.hasPermission(perm)) {
            console.verbose.warn(`[${this.name}] Permission '${perm}' denied.`, fromCtx);
            return false;
        }
        return true;
    }

    /**
     * Returns the data used for the frontend or sv_admins.lua
     */
    getAuthData(): ReactAuthDataType {
        return {
            name: this.name,
            permissions: this.isMaster ? ['all_permissions'] : this.permissions,
            isMaster: this.isMaster,
            isTempPassword: this.isTempPassword,
            profilePicture: this.profilePicture,
            csrfToken: this.csrfToken ?? 'not_set',
        }
    }
}

export type AuthedAdminType = InstanceType<typeof AuthedAdmin>;


/**
 * Return type helper - null reason indicates nothing to print
 */
type AuthLogicReturnType = {
    success: true,
    admin: AuthedAdmin;
} | {
    success: false;
    rejectReason?: string;
};
const successResp = (vaultAdmin: any, csrfToken?: string) => ({
    success: true,
    admin: new AuthedAdmin(vaultAdmin, csrfToken),
} as const)
const failResp = (reason?: string) => ({
    success: false,
    rejectReason: reason,
} as const)


/**
 * ZOD schemas for session auth
 */
const validPassSessAuthSchema = z.object({
    type: z.literal('password'),
    username: z.string(),
    csrfToken: z.string(),
    expiresAt: z.literal(false),
    password_hash: z.string(),
});
export type PassSessAuthType = z.infer<typeof validPassSessAuthSchema>;

const validCfxreSessAuthSchema = z.object({
    type: z.literal('cfxre'),
    username: z.string(),
    csrfToken: z.string(),
    expiresAt: z.number(),
    identifier: z.string(),
});
export type CfxreSessAuthType = z.infer<typeof validCfxreSessAuthSchema>;

const validSessAuthSchema = z.discriminatedUnion('type', [
    validPassSessAuthSchema,
    validCfxreSessAuthSchema
]);


/**
 * Autentication logic used in both websocket and webserver, for both web and nui requests.
 */
export const checkRequestAuth = (
    reqHeader: { [key: string]: unknown },
    reqIp: string,
    isLocalRequest: boolean,
    sessTools: SessToolsType,
) => {
    return typeof reqHeader['x-txadmin-token'] === 'string'
        ? nuiAuthLogic(reqIp, isLocalRequest, reqHeader)
        : normalAuthLogic(sessTools);
}


/**
 * Autentication logic used in both websocket and webserver
 */
export const normalAuthLogic = (
    sessTools: SessToolsType
): AuthLogicReturnType => {
    try {
        // Getting session
        const sess = sessTools.get();
        if (!sess) {
            return failResp();
        }

        // Parsing session auth
        const validationResult = validSessAuthSchema.safeParse(sess?.auth);
        if (!validationResult.success) {
            return failResp();
        }
        const sessAuth = validationResult.data;

        // Checking for expiration
        if (sessAuth.expiresAt !== false && Date.now() > sessAuth.expiresAt) {
            return failResp(`Expired session from '${sess.auth?.username}'.`);
        }

        // Searching for admin in AdminStore
        const vaultAdmin = txCore.adminStore.getAdminByName(sessAuth.username);
        if (!vaultAdmin) {
            return failResp(`Admin '${sessAuth.username}' not found.`);
        }

        // Checking for auth types
        if (sessAuth.type === 'password') {
            if (vaultAdmin.password_hash !== sessAuth.password_hash) {
                return failResp(`Password hash doesn't match for '${sessAuth.username}'.`);
            }
            return successResp(vaultAdmin, sessAuth.csrfToken);
        } else if (sessAuth.type === 'cfxre') {
            //logged in with Steam (citizenfx) or Discord: the account must still have that one linked
            const provider = sessAuth.identifier.startsWith('discord:') ? vaultAdmin.providers.discord : vaultAdmin.providers.citizenfx;
            if (
                typeof provider !== 'object'
                || provider.identifier !== sessAuth.identifier
            ) {
                return failResp(`Cfxre identifier doesn't match for '${sessAuth.username}'.`);
            }
            return successResp(vaultAdmin, sessAuth.csrfToken);
        } else {
            return failResp('Invalid auth type.');
        }
    } catch (error) {
        console.debug(`Error validating session data: ${(error as Error).message}`);
        return failResp('Error validating session data.');
    }
};


/**
 * A player on a server's Admins page (no gmAdmin login of their own): an admin on that server only, with what their
 * level allows in the in-game menu
 */
const ingameVaultAdmin = (srvId: string, identifiers: string[]) => {
    try {
        const row = ingameAdminOf(srvId, identifiers);
        if (!row) return undefined;
        const level = LEVEL_PERMS[row.level];
        //"everything in the in-game menu": what the menu can do with players and the map
        const menuPerms = Object.keys((txCore.adminStore as any).registeredPermissions ?? {})
            .filter((p) => p.startsWith('players.') || p.startsWith('menu.') || p === 'announcement');
        const perms = level === 'all' ? menuPerms : (level ?? []);
        return { name: `${row.name} (in-game admin)`, master: false, permissions: [], servers: { [srvId]: perms }, providers: {} };
    } catch {
        return undefined;
    }
};

/**
 * Autentication & authorization logic used in for nui requests
 */
export const nuiAuthLogic = (
    reqIp: string,
    isLocalRequest: boolean,
    reqHeader: { [key: string]: unknown }
): AuthLogicReturnType => {
    try {
        // Check sus IPs
        if (
            !isLocalRequest
            && !txEnv.isZapHosting
            && !txConfig.webServer.disableNuiSourceCheck
        ) {
            console.verbose.warn(`NUI Auth Failed: reqIp "${reqIp}" not a local or allowed address.`);
            return failResp('Invalid Request: source');
        }

        // DEBUG
        // throw new Error('make sure you know what you are doing');
        // return successResp(new AuthedAdmin({
        //     name: 'tempadmin',
        //     master: true,
        //     permissions: ['all_permissions'],
        //     password_temporary: false,
        // }), undefined);

        // Check missing headers
        if (typeof reqHeader['x-txadmin-token'] !== 'string') {
            return failResp('Invalid Request: token header');
        }
        if (typeof reqHeader['x-txadmin-identifiers'] !== 'string') {
            return failResp('Invalid Request: identifiers header');
        }

        // Check token value
        if (reqHeader['x-txadmin-token'] !== txCore.webServer.luaComToken) {
            const expected = txCore.webServer.luaComToken;
            const censoredExpected = expected.slice(0, 6) + '...' + expected.slice(-6);
            console.verbose.warn(`NUI Auth Failed: token received '${reqHeader['x-txadmin-token']}' !== expected '${censoredExpected}'.`);
            return failResp('Unauthorized: token value');
        }

        // Check identifier array
        const identifiers = reqHeader['x-txadmin-identifiers']
            .split(',')
            .filter((i) => i.length);
        if (!identifiers.length) {
            return failResp('Unauthorized: empty identifier array');
        }

        // Searching for admin in AdminStore, then in the server's own in-game admins (its Admins page)
        let vaultAdmin = txCore.adminStore.getAdminByIdentifiers(identifiers);
        const srvId = serverContext.current()?.id;
        if (!vaultAdmin && srvId) vaultAdmin = ingameVaultAdmin(srvId, identifiers);
        if (!vaultAdmin) {
            if(!reqHeader['x-txadmin-identifiers'].includes('steam:')) {
                return failResp('Unauthorized: you do not have a Steam identifier, which means the server probably has sv_lan enabled. Please disable sv_lan and restart the server to use the in-game menu.');
            } else {
                //this one is handled differently in resource/menu/client/cl_base.lua
                return failResp('nui_admin_not_found');
            }
        }
        //admins with access to some servers only are not admins on the others
        const authed = new AuthedAdmin(vaultAdmin, undefined);
        if (!authed.canAccessServer(serverContext.current()?.id)) return failResp('nui_admin_not_found');
        return successResp(vaultAdmin, undefined);
    } catch (error) {
        console.debug(`Error validating session data: ${(error as Error).message}`);
        return failResp('Error validating auth header');
    }
};
