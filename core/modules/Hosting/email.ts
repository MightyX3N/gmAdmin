/**
 * Accounts' email addresses: payments (like Ko-fi) find accounts by email, and free servers can need a checked email.
 * Checking sends a link through the host's mail server (SMTP, Host area > Settings).
 */
import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { getSetting, one, run, setSetting } from './db';
import { UserError, type UserRow } from './servers';
import { hostingConfig } from './config';

export type SmtpSettings = { host: string, port: number, secure: boolean, user: string, from: string, passSet: boolean };
export const smtpSettings = (): SmtpSettings => ({
    host: getSetting('smtp_host'),
    port: Number(getSetting('smtp_port', '587')) || 587,
    secure: getSetting('smtp_secure') === '1',
    user: getSetting('smtp_user'),
    from: getSetting('smtp_from'),
    passSet: !!getSetting('smtp_pass'),
});
export const emailReady = () => !!(getSetting('smtp_host') && getSetting('smtp_from'));

export const saveSmtp = (b: any) => {
    if (b.smtpHost !== undefined) {
        const host = String(b.smtpHost ?? '').trim();
        if (host && !/^[A-Za-z0-9.-]+$/.test(host)) throw new UserError('The mail server is a name like smtp.example.com.');
        setSetting('smtp_host', host);
    }
    if (b.smtpPort !== undefined) {
        const port = Number(b.smtpPort);
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new UserError('Invalid mail server port.');
        setSetting('smtp_port', String(port));
    }
    if (b.smtpSecure !== undefined) setSetting('smtp_secure', b.smtpSecure ? '1' : '0');
    if (b.smtpUser !== undefined) setSetting('smtp_user', String(b.smtpUser ?? '').trim().slice(0, 200));
    if (b.smtpPass !== undefined) setSetting('smtp_pass', String(b.smtpPass ?? '').slice(0, 500));
    if (b.smtpFrom !== undefined) {
        const from = String(b.smtpFrom ?? '').trim();
        if (from && !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(from)) throw new UserError('"Send from" is an email address.');
        setSetting('smtp_from', from);
    }
};

const transport = () => nodemailer.createTransport({
    host: getSetting('smtp_host'),
    port: Number(getSetting('smtp_port', '587')) || 587,
    secure: getSetting('smtp_secure') === '1',
    auth: getSetting('smtp_user') ? { user: getSetting('smtp_user'), pass: getSetting('smtp_pass') } : undefined,
});

export const sendMail = async (to: string, subject: string, text: string) => {
    if (!emailReady()) throw new UserError('The host hasn\'t set up sending email.');
    await transport().sendMail({ from: getSetting('smtp_from'), to, subject, text });
};

/** A mail to check the mail server works */
export const sendTestMail = async (to: string) => sendMail(to, 'gmAdmin test email', 'This is a test from gmAdmin. Sending email works.');

const secret = () => {
    let s = getSetting('email_secret');
    if (!s) {
        s = crypto.randomBytes(32).toString('hex');
        setSetting('email_secret', s);
    }
    return s;
};
const sign = (data: string) => crypto.createHmac('sha256', secret()).update(data).digest('base64url');

/** The account's email, or null when it has none (accounts made in the panel start without one) */
export const emailOf = (user: UserRow) => /@admins\.gmadmin$/i.test(user.email) ? null : user.email;

/** Sets an account's email (not checked yet); sends the link to check it when the host can send email */
export const setEmail = async (user: UserRow, emailRaw: unknown) => {
    const email = String(emailRaw ?? '').trim();
    if (!email) {
        run('UPDATE users SET email = ?, email_checked = 0 WHERE id = ?', `${user.username.toLowerCase()}@admins.gmadmin`, user.id);
        return { sent: false };
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 200 || /@admins\.gmadmin$/i.test(email)) throw new UserError('That isn\'t an email address.');
    if (one('SELECT id FROM users WHERE email = ? COLLATE NOCASE AND id != ?', email, user.id)) throw new UserError('Another account has that email.');
    if (email.toLowerCase() !== user.email.toLowerCase()) run('UPDATE users SET email = ?, email_checked = 0 WHERE id = ?', email, user.id);
    if (!emailReady()) return { sent: false };
    await sendCheckMail({ ...user, email });
    return { sent: true };
};

export const sendCheckMail = async (user: UserRow) => {
    const email = emailOf(user);
    if (!email) throw new UserError('Add an email first.');
    const expires = Date.now() + 2 * 86_400_000;
    const data = `${user.id}.${expires}`;
    const token = `${data}.${sign(`${data}.${email.toLowerCase()}`)}`;
    const link = `${hostingConfig.publicUrl().replace(/\/+$/, '')}/auth/email-check?t=${encodeURIComponent(token)}`;
    await sendMail(email, 'Check your email for gmAdmin',
        `Hi ${user.username},\n\nOpen this link to check this is your email:\n${link}\n\nThe link works for 2 days. If you didn't ask for this, ignore this email.`);
};

/** The link from the email: marks the email as checked when it still matches */
export const checkEmailToken = (token: string) => {
    const [id, expires, sig] = String(token ?? '').split('.');
    if (!id || !expires || !sig || Number(expires) < Date.now()) return false;
    const user = one<UserRow>('SELECT * FROM users WHERE id = ?', Number(id));
    const email = user ? emailOf(user) : null;
    if (!user || !email) return false;
    const expect = sign(`${id}.${expires}.${email.toLowerCase()}`);
    if (expect.length !== sig.length || !crypto.timingSafeEqual(Buffer.from(expect), Buffer.from(sig))) return false;
    run('UPDATE users SET email_checked = 1 WHERE id = ?', user.id);
    return true;
};
