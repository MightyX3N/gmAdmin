const modulename = 'MapData';
import consoleFactory from '@lib/console';
const console = consoleFactory(modulename);

/**
 * gmAdmin's map API: gamemodes, addons and plugins tell gmAdmin where things are on the map
 * (for now: each player's waypoint). gmAdmin has no map itself, it only keeps this information
 * and shares it, so the in-game menu can teleport to a waypoint and plugins can use it.
 *
 * Garry's Mod addons use GMADMIN.Map in Lua (it sends the updates here), plugins use api.map,
 * and plugins for other games can set the same data from their own game integration.
 */
export type MapPoint = {
    x: number;
    y: number;
    z: number;
    label?: string;
};
type WaypointEntry = MapPoint & { source: string; ts: number };
type WaypointListener = (netid: number, point: MapPoint | null, source: string) => void;

const isPoint = (p: any): p is MapPoint => (
    p && typeof p === 'object'
    && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)
    && (p.label === undefined || typeof p.label === 'string')
);

class MapData {
    private mutex: string | null = null;
    private waypoints = new Map<number, WaypointEntry>();
    private listeners = new Set<WaypointListener>();

    /** Waypoints belong to one server run (player ids are reused after a restart) */
    private checkMutex() {
        const current = txCore.fxRunner.child?.mutex ?? null;
        if (current !== this.mutex) {
            this.mutex = current;
            this.waypoints.clear();
        }
    }

    public getWaypoint(netid: number): (MapPoint & { source: string }) | null {
        this.checkMutex();
        const wp = this.waypoints.get(netid);
        if (!wp) return null;
        return { x: wp.x, y: wp.y, z: wp.z, label: wp.label, source: wp.source };
    }

    public getWaypoints() {
        this.checkMutex();
        const out: Record<number, MapPoint & { source: string }> = {};
        for (const [netid, wp] of this.waypoints) {
            out[netid] = { x: wp.x, y: wp.y, z: wp.z, label: wp.label, source: wp.source };
        }
        return out;
    }

    /**
     * Sets (or clears, with null) a player's waypoint.
     * fromGame: the update came from the game server, so it isn't sent back to it.
     */
    public setWaypoint(netid: number, point: MapPoint | null, source: string, fromGame = false) {
        if (!Number.isInteger(netid) || netid < 0) throw new Error('invalid netid');
        if (point !== null && !isPoint(point)) throw new Error('invalid point, expected { x, y, z, label? }');
        this.checkMutex();
        if (point) {
            this.waypoints.set(netid, { x: point.x, y: point.y, z: point.z, label: point.label, source, ts: Date.now() });
        } else {
            this.waypoints.delete(netid);
        }
        if (!fromGame) {
            txCore.fxRunner.sendEvent('mapWaypoint', { netid, point, source });
        }
        for (const listener of this.listeners) {
            try {
                listener(netid, point, source);
            } catch (error) {
                console.verbose.warn(`Waypoint listener failed: ${(error as Error).message}`);
            }
        }
    }

    public onWaypoint(listener: WaypointListener) {
        this.listeners.add(listener);
        return () => this.listeners.delete(listener);
    }

    /** Updates sent by the game server's addon */
    public handleGamePayload(payload: any) {
        const netid = Number(payload?.netid);
        const point = payload?.point ?? null;
        const source = typeof payload?.source === 'string' ? payload.source.slice(0, 64) : 'game';
        try {
            this.setWaypoint(netid, point, source, true);
        } catch (error) {
            console.verbose.warn(`Ignoring invalid map update: ${(error as Error).message}`);
        }
    }

    public handlePlayerDropped(netid: number) {
        this.waypoints.delete(netid);
    }
}

export const mapData = new MapData();
