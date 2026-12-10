/**
 * Where people get help. Accounts: the host's support (Host area → Settings → Support), or nothing when the host
 * set none. The host: gmAdmin's own GitHub, for problems with gmAdmin itself.
 * Kept here (not only in a hook) so error toasts and the crash page can read it too.
 */
export type SupportInfo = { contact: string | null, isHost: boolean };
let current: SupportInfo = { contact: null, isHost: false };
export const setSupportInfo = (s: SupportInfo | undefined) => { if (s) current = s; };
export const supportInfo = () => current;

export const GMADMIN_ISSUES = 'https://github.com/MightyX3N/gmAdmin/issues';
/** A link to open for a support contact (an email address becomes mailto:) */
export const supportHref = (contact: string) => /^[^\s@/]+@[^\s@]+$/.test(contact) ? `mailto:${contact}` : contact;
/** How a contact reads in a sentence: without https:// */
export const supportText = (contact: string) => contact.replace(/^https?:\/\//, '').replace(/\/$/, '');
/** Where Support in the menu goes: the host's support for accounts, gmAdmin's GitHub for the host; null: no Support */
export const supportLink = () => current.isHost ? GMADMIN_ISSUES : current.contact ? supportHref(current.contact) : null;
