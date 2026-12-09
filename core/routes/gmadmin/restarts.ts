const modulename = 'WebServer:Restarts';
import type { AuthedCtx } from '@modules/WebServer/ctxTypes';
import { parseSchedule } from '@lib/misc';

/**
 * GET /gmadmin/restarts: the server's restart schedule (times of day)
 */
export const restartsGet = async (ctx: AuthedCtx) => {
    return ctx.send({
        schedule: txConfig.restarter.schedule,
        canEdit: ctx.admin.hasPermission('settings.write'),
    });
};

/**
 * POST /gmadmin/restarts {schedule: ["06:00", ...]}
 */
export const restartsSave = async (ctx: AuthedCtx) => {
    if (!ctx.admin.testPermission('settings.write', modulename)) {
        return ctx.send({ error: 'You don\'t have permission to change settings.' });
    }
    const input = (ctx.request.body as any)?.schedule;
    if (!Array.isArray(input)) return ctx.send({ error: 'Invalid request.' });
    const parsed = parseSchedule(input.map((t: unknown) => String(t).trim()).filter(Boolean));
    if (parsed.invalid.length) return ctx.send({ error: `Not a time of day: ${parsed.invalid.join(', ')}. Use 24-hour times like 06:00.` });
    const schedule = [...new Set(parsed.valid.map((v) => v.string))];
    txCore.configStore.saveConfigs({ restarter: { schedule } }, ctx.admin.name);
    ctx.admin.logAction(schedule.length ? `Set the restart schedule to ${schedule.join(', ')}.` : 'Turned off scheduled restarts.');
    return ctx.send({ success: true, schedule });
};
