import { getSetting } from '@modules/Hosting/db';

/**
 * Logging in with Steam is on when the host turned it on (Host area > Settings). Until the host decides,
 * it stays on for installs where an admin already linked a Steam account, so nobody is locked out.
 */
export const steamLoginEnabled = () => {
    let value = '';
    try {
        value = getSetting('login_steam');
    } catch { }
    if (value === '1') return true;
    if (value === '0') return false;
    const raw = txCore.adminStore.getRawAdminsList?.();
    const admins = (Array.isArray(raw) ? raw : []) as any[];
    return admins.some((a: any) => a?.providers?.citizenfx?.identifier);
};
