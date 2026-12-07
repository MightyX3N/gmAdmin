import { useEffect, useRef, useState } from "react";
import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import "@xterm/xterm/css/xterm.css";
import { SendHorizonalIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

export type ConsoleEvents = {
    onStatus?: (state: string) => void;
    onStats?: (stats: any) => void;
    onError?: (msg: string) => void;
};

/**
 * The server console, through the hub's websocket to the node
 */
export default function Console({ serverId, canSend, events }: { serverId: number, canSend: boolean, events?: ConsoleEvents }) {
    const termDiv = useRef<HTMLDivElement>(null);
    const wsRef = useRef<WebSocket | null>(null);
    const eventsRef = useRef(events);
    eventsRef.current = events;
    const [connected, setConnected] = useState(false);
    const [command, setCommand] = useState('');
    const history = useRef<string[]>([]);
    const histPos = useRef(-1);

    useEffect(() => {
        const term = new Terminal({
            convertEol: true,
            disableStdin: true,
            fontFamily: "'JetBrains Mono Variable', monospace",
            fontSize: 13,
            scrollback: 5000,
            theme: { background: '#0b0c0e' },
        });
        const fit = new FitAddon();
        term.loadAddon(fit);
        term.open(termDiv.current!);
        const doFit = () => { try { fit.fit(); } catch { } };
        doFit();
        const ro = new ResizeObserver(doFit);
        ro.observe(termDiv.current!);

        let closed = false;
        let retry: ReturnType<typeof setTimeout>;
        const connect = () => {
            const proto = location.protocol === 'https:' ? 'wss' : 'ws';
            const ws = new WebSocket(`${proto}://${location.host}/api/client/servers/${serverId}/ws`);
            wsRef.current = ws;
            ws.onopen = () => setConnected(true);
            ws.onmessage = (m) => {
                let msg: any;
                try { msg = JSON.parse(m.data); } catch { return; }
                const arg = msg.args?.[0];
                switch (msg.event) {
                    case 'auth success':
                        ws.send(JSON.stringify({ event: 'send logs', args: [null] }));
                        break;
                    case 'history':
                        //everything the hub has for this server (install output, or the last run), replacing what's shown
                        term.reset();
                        for (const line of (Array.isArray(arg) ? arg : [])) term.writeln(String(line));
                        break;
                    case 'hub message':
                        term.writeln(`\x1b[36m[hub] ${arg}\x1b[0m`);
                        break;
                    case 'hub status':
                        eventsRef.current?.onStatus?.(String(arg) === 'install_failed' ? 'install_failed' : String(arg));
                        break;
                    case 'console output':
                    case 'install output':
                        term.writeln(String(arg ?? ''));
                        break;
                    case 'daemon message':
                        term.writeln(`\x1b[33m[node]\x1b[0m ${arg}`);
                        break;
                    case 'status':
                        eventsRef.current?.onStatus?.(String(arg));
                        break;
                    case 'stats':
                        try { eventsRef.current?.onStats?.(JSON.parse(arg)); } catch { }
                        break;
                    case 'install started':
                        term.writeln('\x1b[36m[hub] Installing...\x1b[0m');
                        break;
                    case 'install completed':
                        term.writeln('\x1b[32m[hub] Install finished.\x1b[0m');
                        eventsRef.current?.onStatus?.('installed');
                        break;
                    case 'daemon error':
                    case 'hub error':
                        term.writeln(`\x1b[31m[${msg.event === 'hub error' ? 'hub' : 'node'}] ${arg}\x1b[0m`);
                        eventsRef.current?.onError?.(String(arg));
                        break;
                }
            };
            ws.onclose = () => {
                setConnected(false);
                if (!closed) retry = setTimeout(connect, 3000);
            };
        };
        connect();
        return () => {
            closed = true;
            clearTimeout(retry);
            wsRef.current?.close();
            ro.disconnect();
            term.dispose();
        };
    }, [serverId]);

    const send = (e: React.FormEvent) => {
        e.preventDefault();
        const cmd = command.trim();
        if (!cmd || wsRef.current?.readyState !== WebSocket.OPEN) return;
        wsRef.current.send(JSON.stringify({ event: 'send command', args: [cmd] }));
        history.current = [cmd, ...history.current.filter((c) => c !== cmd)].slice(0, 50);
        histPos.current = -1;
        setCommand('');
    };
    const onKey = (e: React.KeyboardEvent) => {
        if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
            e.preventDefault();
            const next = Math.max(-1, Math.min(history.current.length - 1, histPos.current + (e.key === 'ArrowUp' ? 1 : -1)));
            histPos.current = next;
            setCommand(next === -1 ? '' : history.current[next]);
        }
    };

    return (
        <div className="flex flex-col rounded-lg border overflow-hidden bg-[#0b0c0e]">
            <div ref={termDiv} className="h-[min(60vh,560px)] min-h-64 p-2" />
            <form onSubmit={send} className="flex gap-2 border-t bg-card p-2">
                <Input
                    className="font-mono"
                    placeholder={!connected ? 'Connecting to the console...' : canSend ? 'Type a command' : 'Start the server to send commands'}
                    value={command}
                    onChange={(e) => setCommand(e.target.value)}
                    onKeyDown={onKey}
                    disabled={!connected || !canSend}
                />
                <Button type="submit" disabled={!connected || !canSend} aria-label="Send">
                    <SendHorizonalIcon className="size-4" />
                </Button>
            </form>
        </div>
    );
}
