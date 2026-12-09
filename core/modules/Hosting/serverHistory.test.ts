import { suite, it, expect } from 'vitest';
import { historyKind } from './serverHistory';

suite('server history kinds', () => {
    it('reads what gmAdmin\'s routes write', () => {
        expect(historyKind('Banned: griefer_99')).toBe('Ban');
        expect(historyKind('Banned player "x": spam')).toBe('Ban');
        expect(historyKind('Revoked ban id ABC from x')).toBe('Unban');
        expect(historyKind('Revoked warn id ABC from x')).toBe('Warn');
        expect(historyKind('Added to the allowlist: Mathias_DK')).toBe('Allowlist');
        expect(historyKind('Turned the allowlist on.')).toBe('Allowlist');
        expect(historyKind('Kicked "x": spam')).toBe('Kick');
        expect(historyKind('RESTART SERVER', true)).toBe('Server');
        expect(historyKind('say hello', true)).toBe('Command');
        expect(historyKind('Edited file garrysmod/cfg/server.cfg')).toBe('Files');
        expect(historyKind('Deleted IDs/HWIDs a from player "x" with license y.')).toBe('Players');
        expect(historyKind('Changing game settings.')).toBe('Settings');
        expect(historyKind('Set the restart schedule to 06:00.')).toBe('Restarts');
        expect(historyKind('Added bob as an admin of this server.')).toBe('Admins');
        expect(historyKind('Removed Workshop item 123')).toBe('Addons');
        expect(historyKind('Changed the allowlist settings.')).toBe('Settings');
        expect(historyKind('Something new')).toBe('Other');
    });
});
