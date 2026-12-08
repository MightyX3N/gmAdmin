const modulename = 'WebSocket';
import { Server as SocketIO, Socket, RemoteSocket } from 'socket.io';
import consoleFactory from '@lib/console';
import statusRoom from './wsRooms/status';
import dashboardRoom from './wsRooms/dashboard';
import playerlistRoom from './wsRooms/playerlist';
import liveconsoleRoom from './wsRooms/liveconsole';
import serverlogRoom from './wsRooms/serverlog';
import { AuthedAdminType, checkRequestAuth } from './authLogic';
import { SocketWithSession } from './ctxTypes';
import { isIpAddressLocal } from '@lib/host/isIpAddressLocal';
import { txEnv } from '@core/globalData';
import { serverContext } from '@lib/serverContext';
import { pickServerId } from './middlewares/serverCtxMw';
const console = consoleFactory(modulename);

//Types
export type RoomCommandHandlerType = {
    permission: string | true;
    handler: (admin: AuthedAdminType, ...args: any) => any
}

export type RoomType = {
    permission: string | true;
    eventName: string;
    cumulativeBuffer: boolean;
    outBuffer: any;
    commands?: Record<string, RoomCommandHandlerType>;
    initialData: () => any;
}

//Rooms are per game server: socket.io room names are '<room>#<serverId>'
const roomKey = (roomName: string, serverId: string) => `${roomName}#${serverId}`;
const VALID_ROOMS = ['status', 'dashboard', 'liveconsole', 'serverlog', 'playerlist'] as const;
type RoomNames = typeof VALID_ROOMS[number];


//Helpers
const getIP = (socket: SocketWithSession) => {
    return socket?.request?.socket?.remoteAddress ?? 'unknown';
};
const terminateSession = (socket: SocketWithSession, reason: string, shouldLog = true) => {
    try {
        socket.emit('logout', reason);
        socket.disconnect();
        if (shouldLog) {
            console.verbose.warn('SocketIO', 'dropping new connection:', reason);
        }
    } catch (error) { }
};
const forceUiReload = (socket: SocketWithSession) => {
    try {
        socket.emit('refreshToUpdate');
        socket.disconnect();
    } catch (error) { }
};
const sendShutdown = (socket: SocketWithSession) => {
    try {
        socket.emit('txAdminShuttingDown');
        socket.disconnect();
    } catch (error) { }
};

export default class WebSocket {
    readonly #io: SocketIO;
    readonly #rooms: Record<RoomNames, RoomType>;
    /** Each server's pending room data: serverId -> room -> buffer */
    readonly #buffers = new Map<string, Partial<Record<RoomNames, any>>>();
    #eventBuffer: { name: string, data: any }[] = [];

    constructor(io: SocketIO) {
        this.#io = io;
        this.#rooms = {
            status: statusRoom,
            dashboard: dashboardRoom,
            playerlist: playerlistRoom,
            liveconsole: liveconsoleRoom,
            serverlog: serverlogRoom,
        };

        setInterval(this.flushBuffers.bind(this), 250);
    }


    /**
     * Sends a shutdown signal to all connected clients
     */
    public async handleShutdown() {
        const sockets = await this.#io.fetchSockets();
        for (const socket of sockets) {
            //@ts-ignore
            sendShutdown(socket);
        }
    }


    /**
     * Refreshes the auth data for all connected admins
     * If an admin is not authed anymore, they will be disconnected
     * If an admin lost permission to a room, they will be kicked out of it
     * This is called from AdminStore.refreshOnlineAdmins()
     */
    async reCheckAdminAuths() {
        const sockets = await this.#io.fetchSockets();
        console.verbose.warn(`SocketIO`, `AdminStore changed, refreshing auth for ${sockets.length} sockets.`);
        for (const socket of sockets) {
            //@ts-ignore
            const reqIp = getIP(socket);
            const authResult = checkRequestAuth(
                socket.handshake.headers,
                reqIp,
                isIpAddressLocal(reqIp),
                //@ts-ignore
                socket.sessTools
            );
            if (!authResult.success) {
                //@ts-ignore
                return terminateSession(socket, 'session invalidated by websocket.reCheckAdminAuths()', true);
            }

            //Sending auth data update - even if nothing changed (with the permissions on this socket's server)
            const { admin: authedAdmin } = authResult;
            const sockServerId = [...socket.rooms].find((r) => r.includes('#'))?.split('#')[1];
            const sockServer = sockServerId ? serverContext.get(sockServerId) : undefined;
            socket.emit('updateAuthData', sockServer
                ? serverContext.run(sockServer, () => authedAdmin.getAuthData())
                : authedAdmin.getAuthData());

            //Checking permission of all joined rooms (on the server each room is for)
            for (const roomName of socket.rooms) {
                if (roomName === socket.id) continue;
                const [baseName, roomServerId] = roomName.split('#');
                const roomData = this.#rooms[baseName as RoomNames];
                if (!roomData) continue;
                const roomServer = serverContext.get(roomServerId);
                const allowed = !!roomServer && serverContext.run(roomServer, () => authedAdmin.canAccessServer(roomServer.id)
                    && (roomData.permission === true || authedAdmin.hasPermission(roomData.permission)));
                if (!allowed) socket.leave(roomName);
            }
        }
    }


    /**
     * Handles incoming connection requests,
     */
    handleConnection(socket: SocketWithSession) {
        //Which game server this socket is about (the panel sends it), everything below runs for it
        const serverId = pickServerId(undefined, socket.handshake.query.server);
        const server = serverContext.get(serverId);
        if (!server || server.state !== 'running') {
            return terminateSession(socket, `unknown server '${serverId}'`);
        }
        return serverContext.run(server, () => this.handleServerConnection(socket, server.id));
    }

    private handleServerConnection(socket: SocketWithSession, serverId: string) {
        //Check the UI version
        if (socket.handshake.query.uiVersion && socket.handshake.query.uiVersion !== txEnv.txaVersion) {
            return forceUiReload(socket);
        }

        try {
            //Checking for session auth
            const reqIp = getIP(socket);
            const authResult = checkRequestAuth(
                socket.handshake.headers,
                reqIp,
                isIpAddressLocal(reqIp),
                socket.sessTools
            );
            if (!authResult.success) {
                return terminateSession(socket, 'invalid session', false);
            }
            const { admin: authedAdmin } = authResult;
            if (!authedAdmin.canAccessServer(serverId)) {
                //not a logout: the panel moves the tab to a server this admin has
                socket.disconnect();
                return;
            }


            //Check if joining any room
            if (typeof socket.handshake.query.rooms !== 'string') {
                return terminateSession(socket, 'no query.rooms');
            }

            //Validating requested rooms
            const requestedRooms = socket.handshake.query.rooms
                .split(',')
                .filter((v, i, arr) => arr.indexOf(v) === i)
                .filter(r => VALID_ROOMS.includes(r as any));
            if (!requestedRooms.length) {
                return terminateSession(socket, 'no valid room requested');
            }

            //To prevent user from receiving data duplicated in initial data and buffer data
            //we need to flush the buffers first. This is a bit hacky, but performance shouldn't
            //really be an issue since we are first validating the user auth.
            this.flushBuffers();

            //For each valid requested room
            for (const requestedRoomName of requestedRooms) {
                const room = this.#rooms[requestedRoomName as RoomNames];

                //Checking Perms
                if (room.permission !== true && !authedAdmin.hasPermission(room.permission)) {
                    continue;
                }

                //Setting up event handlers
                for (const [commandName, commandData] of Object.entries(room.commands ?? [])) {
                    if (commandData.permission === true || authedAdmin.hasPermission(commandData.permission)) {
                        const server = serverContext.current()!;
                        socket.on(commandName, (...args) => {
                            //Checking if admin is still in the room - perms change can make them be kicked out of room
                            if (socket.rooms.has(roomKey(requestedRoomName, serverId))) {
                                serverContext.run(server, () => commandData.handler(authedAdmin, ...args));
                            } else {
                                console.verbose.debug('SocketIO', `Command '${requestedRoomName}#${commandName}' was ignored due to admin not being in the room.`);
                            }
                        });
                    }
                }

                //Sending initial data
                socket.join(roomKey(requestedRoomName, serverId));
                socket.emit(room.eventName, room.initialData());
            }

            //General events
            socket.on('disconnect', (reason) => {
                // console.verbose.debug('SocketIO', `Client disconnected with reason: ${reason}`);
            });
            socket.on('error', (error) => {
                console.verbose.debug('SocketIO', `Socket error with message: ${error.message}`);
            });

            // console.verbose.log('SocketIO', `Connected: ${authedAdmin.name} from ${getIP(socket)}`);
        } catch (error) {
            console.error('SocketIO', `Error handling new connection: ${(error as Error).message}`);
            socket.disconnect();
        }
    }


    /**
     * Adds data to a room's buffer (of the server the current code runs for)
     */
    buffer<T>(roomName: RoomNames, data: T) {
        const room = this.#rooms[roomName];
        if (!room) throw new Error('Room not found');
        const bufs = this.#serverBuffers();

        if (room.cumulativeBuffer) {
            const empty = Array.isArray(room.outBuffer) ? [] : '';
            const current = bufs[roomName] ?? empty;
            if (Array.isArray(current)) {
                current.push(data);
                bufs[roomName] = current;
            } else if (typeof current === 'string') {
                bufs[roomName] = current + data;
            } else {
                throw new Error(`cumulative buffers can only be arrays or strings`);
            }
        } else {
            bufs[roomName] = data;
        }
    }

    #serverBuffers() {
        const id = serverContext.current()!.id;
        let bufs = this.#buffers.get(id);
        if (!bufs) {
            bufs = {};
            this.#buffers.set(id, bufs);
        }
        return bufs;
    }


    /**
     * Flushes the data buffers of every server to its own rooms
     * NOTE: this will also send data to users that no longer have permissions
     */
    flushBuffers() {
        for (const [serverId, bufs] of this.#buffers) {
            for (const [roomName, data] of Object.entries(bufs)) {
                const room = this.#rooms[roomName as RoomNames];
                if (data === null || data === undefined) continue;
                if (room.cumulativeBuffer && !data.length) continue;
                this.#io.to(roomKey(roomName, serverId)).emit(room.eventName, data);
                bufs[roomName as RoomNames] = room.cumulativeBuffer ? (Array.isArray(data) ? [] : '') : null;
            }
        }

        //Sending events
        for (const event of this.#eventBuffer) {
            this.#io.emit(event.name, event.data);
        }
        this.#eventBuffer = [];
    }


    /**
     * Pushes the initial data again for everyone in a room (of the server the current code runs for)
     * NOTE: we probably don't need to wait one tick, but since we are working with 
     * event handling, things might take a tick to update their status (maybe discord bot?)
     */
    pushRefresh(roomName: RoomNames) {
        if (!VALID_ROOMS.includes(roomName)) throw new Error(`Invalid room '${roomName}'.`);
        const room = this.#rooms[roomName];
        if (room.cumulativeBuffer) throw new Error(`The room '${roomName}' has a cumulative buffer.`);
        const bufs = this.#serverBuffers();
        setImmediate(() => {
            bufs[roomName] = room.initialData();
        });
    }


    /**
     * Broadcasts an event to all connected clients
     * This is used for data syncs that are not related to a specific room
     * eg: update available
     */
    pushEvent<T>(name: string, data: T) {
        this.#eventBuffer.push({ name, data });
    }
};
