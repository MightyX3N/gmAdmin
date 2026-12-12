import crypto from 'node:crypto';
import { all, run } from './db';

/**
 * Webhooks: a POST with the event as JSON, signed with the webhook's secret
 * (header X-GmAdmin-Signature: sha256=<hex HMAC of the body>).
 */
export const WEBHOOK_EVENTS = [
    'server.created',
    'server.installed',
    'server.install_failed',
    'server.updated',
    'server.deleted',
    'server.suspended',
    'server.unsuspended',
    'server.started',
    'server.stopped',
    'user.created',
    'user.updated',
    'user.deleted',
    'pool.created',
    'pool.changed',
    'pool.ended',
    'pool.transferred',
    'pool.moved',
    'shop.paid',
    'shop.renewed',
    'shop.changed',
    'shop.failed',
    'shop.cancelled',
    'shop.refunded',
    'shop.credits',
    'server.transferred',
    'app.installed',
    'app.install_failed',
    'app.transferred',
    'role.changed',
] as const;
export type WebhookEvent = typeof WEBHOOK_EVENTS[number] | 'test';

type WebhookRow = { id: number, url: string, secret: string, events: string, enabled: number };

export const signBody = (secret: string, body: string) => 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');

export const deliver = async (hook: WebhookRow, event: WebhookEvent, data: unknown) => {
    const body = JSON.stringify({ event, timestamp: new Date().toISOString(), data });
    let status: string;
    try {
        const resp = await fetch(hook.url, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                'User-Agent': 'gmAdmin-Webhook',
                'X-GmAdmin-Event': event,
                'X-GmAdmin-Signature': signBody(hook.secret, body),
            },
            body,
            signal: AbortSignal.timeout(10_000),
        });
        status = `${resp.status} at ${new Date().toISOString()}`;
    } catch (error) {
        status = `failed: ${(error as Error).message} at ${new Date().toISOString()}`;
    }
    try { run('UPDATE webhooks SET last_status = ? WHERE id = ?', status, hook.id); } catch { }
    return status;
};

export const emitEvent = (event: WebhookEvent, data: unknown) => {
    let hooks: WebhookRow[] = [];
    try {
        hooks = all<WebhookRow>('SELECT * FROM webhooks WHERE enabled = 1');
    } catch {
        return;
    }
    for (const hook of hooks) {
        let events: string[] = [];
        try { events = JSON.parse(hook.events); } catch { }
        if (!events.includes('*') && !events.includes(event)) continue;
        void deliver(hook, event, data);
    }
};
