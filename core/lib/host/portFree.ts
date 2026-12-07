import net from 'node:net';
import dgram from 'node:dgram';

const tcpFree = (port: number) => new Promise<boolean>((resolve) => {
    const srv = net.createServer();
    srv.once('error', () => resolve(false));
    srv.listen({ port, host: '0.0.0.0', exclusive: true }, () => srv.close(() => resolve(true)));
});
const udpFree = (port: number) => new Promise<boolean>((resolve) => {
    const sock = dgram.createSocket('udp4');
    sock.once('error', () => { sock.close(); resolve(false); });
    sock.bind(port, '0.0.0.0', () => sock.close(() => resolve(true)));
});

/** Whether a port is free on this machine right now, for both TCP and UDP (game servers use both) */
export const portFree = async (port: number) => (await tcpFree(port)) && (await udpFree(port));

/** The first port from `from` up that is free on the machine and not in `taken` */
export const firstFreePort = async (from: number, taken: Iterable<number> = [], tries = 500) => {
    const avoid = new Set(taken);
    for (let port = from; port < Math.min(65535, from + tries); port++) {
        if (avoid.has(port)) continue;
        if (await portFree(port)) return port;
    }
    return null;
};
