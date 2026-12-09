import { getSetting } from '@modules/Hosting/db';

/**
 * Logging in with Steam (Host area > Settings): on by default, so people can log in with the Steam account
 * linked to their gmAdmin account.
 */
export const steamLoginEnabled = () => {
    let value = '';
    try {
        value = getSetting('login_steam');
    } catch { }
    //on unless the host turned it off
    return value !== '0';
};
