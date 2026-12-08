import { run } from './db';

export const logActivity = (a: { userId?: number, serverId?: number, event: string, details?: string, ip?: string }) => {
    try {
        run('INSERT INTO activity (user_id, server_id, event, details, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)',
            a.userId ?? null, a.serverId ?? null, a.event, a.details ?? '', a.ip ?? null, Date.now());
    } catch (error) {
        console.error('Could not log activity:', (error as Error).message);
    }
};
