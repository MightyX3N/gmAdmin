import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { atom, useAtom } from 'jotai';
import { useLocation } from 'wouter';
import Markdown from 'react-markdown';
import { Loader2Icon, SendIcon, SparklesIcon, SquareIcon, XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api, useApi } from '@/pages/hosting/api';
import { Cr } from '@/pages/billing/bits';
import { areaOf } from '@/layout/navItems';
import { getCurrentServerId, switchServer } from '@/lib/currentServer';
import { useServersList } from '@/pages/gmadmin/ServersPage';
import { cn } from '@/lib/utils';

export const assistantOpenAtom = atom(false);

export type AssistantInfo = {
    allowed: boolean, why: string | null, free: number | null, left: number | null, cost: number, host: boolean,
    creditsName: string, canRead: boolean, canChange: boolean,
};
export const useAssistantInfo = () => useApi<AssistantInfo>('/gmadmin/assistant', { revalidateOnFocus: false });

type Result = { line: string, ok: boolean, message?: string, serverId?: string, newServerId?: string, actions?: string[] };
type Card = { picture?: string | null, details?: string, link?: string, note?: string } | null;
type Offer = { id: string, lines: string[], cards?: Card[], state: 'open' | 'busy' | 'done' | 'no', results?: Result[] };
type Msg = { role: 'user' | 'assistant', text: string, offer?: Offer, error?: boolean };

//the conversation stays while the panel is closed and opened again (one per server, and one away from servers)
const talks = new Map<string, Msg[]>();

const WARNING = 'Answers might not be perfect. Check them before you rely on them.';

/** What the AI wrote: lists and code, no HTML */
function Answer({ text }: { text: string }) {
    return (
        <div className="text-sm flex flex-col gap-2 [&_ol]:list-decimal [&_ul]:list-disc [&_ol]:pl-[18px] [&_ul]:pl-[18px] [&_ol]:m-0 [&_ul]:m-0 [&_li]:mt-1 [&_p]:m-0
            [&_code]:bg-secondary [&_code]:rounded [&_code]:px-1 [&_code]:py-px [&_code]:text-[13px] [&_pre]:bg-secondary [&_pre]:rounded-md [&_pre]:p-2 [&_pre]:overflow-x-auto [&_a]:underline">
            <Markdown>{text}</Markdown>
        </div>
    );
}

/** Markdown on one line (the card's own lines) */
const Line = ({ text }: { text: string }) => <div className="min-w-0 [&_p]:m-0 [&_code]:bg-secondary [&_code]:rounded [&_code]:px-1"><Markdown>{text}</Markdown></div>;

function OfferCard({ offer, onDo, onChange, onNo, onRestart }: { offer: Offer, onDo: () => void, onChange: () => void, onNo: () => void, onRestart: (serverId: string) => void }) {
    //after "Do it": what happened, in a card of its own colour
    if (offer.state === 'done' && offer.results) {
        const ok = offer.results.every((r) => r.ok);
        return (
            <div className={cn('rounded-xl border bg-card p-4 flex flex-col gap-2', ok ? 'border-green-800' : 'border-red-900')} data-offer-result={ok ? 'done' : 'failed'}>
                <div className={cn('text-xs font-bold tracking-[.06em]', ok ? 'text-green-300' : 'text-red-300')}>{ok ? 'DONE' : 'DIDN\'T WORK'}</div>
                {offer.results.map((r, i) => (
                    <div key={i} className="text-sm flex flex-col gap-1.5">
                        {(!r.ok || !r.message || offer.results!.length > 1) && <Line text={r.line} />}
                        {r.message && <div className={cn(!r.ok && 'text-red-200')}><Line text={r.message} /></div>}
                        {r.ok && (r.actions?.length || r.newServerId) ? (
                            <div className="flex gap-2 flex-wrap">
                                {r.actions?.includes('restart') && r.serverId && <Button variant="outline" size="sm" className="h-9" onClick={() => onRestart(r.serverId!)}>Restart the server</Button>}
                                {r.actions?.includes('workshop') && r.serverId && <Button variant="outline" size="sm" className="h-9" onClick={() => switchServer(r.serverId!, '/server/workshop')}>Workshop &amp; addons</Button>}
                                {r.actions?.includes('plugins') && r.serverId && <Button variant="outline" size="sm" className="h-9" onClick={() => switchServer(r.serverId!, '/server/plugins')}>Plugins</Button>}
                                {r.newServerId && <Button variant="outline" size="sm" className="h-9" onClick={() => switchServer(r.newServerId!, '/server/console')}>Open it</Button>}
                            </div>
                        ) : null}
                    </div>
                ))}
            </div>
        );
    }
    const note = offer.cards?.find((c) => c?.note)?.note;
    return (
        <div className="rounded-xl border border-violet-700 bg-card p-4 flex flex-col gap-2.5" data-offer={offer.id}>
            <div className="hidden sm:block text-xs font-bold tracking-[.06em] text-violet-300">I CAN DO THIS FOR YOU</div>
            {offer.lines.map((l, i) => {
                const c = offer.cards?.[i];
                return (
                    <div key={i} className="text-sm flex gap-3 items-center">
                        {c?.picture && <img src={c.picture} alt="" className="size-[72px] rounded-lg object-cover shrink-0 bg-secondary" />}
                        <div className="min-w-0 flex flex-col gap-0.5">
                            <Line text={l} />
                            {(c?.details || c?.link) && <div className="text-xs text-muted-foreground">{c.details}{c.details && c.link ? ' · ' : ''}{c.link && <a href={c.link} target="_blank" rel="noreferrer" className="text-blue-300 underline">{/steamcommunity/.test(c.link) ? 'Open on the Workshop' : 'Open on Modrinth'}</a>}</div>}
                        </div>
                    </div>
                );
            })}
            {note && offer.state !== 'no' && <div className="text-xs text-muted-foreground">{note}</div>}
            {offer.state === 'open' || offer.state === 'busy' ? (
                <div className="flex gap-2 flex-wrap">
                    <Button onClick={onDo} disabled={offer.state === 'busy'}>{offer.state === 'busy' && <Loader2Icon className="size-4 mr-2 animate-spin" />}Do it</Button>
                    <Button variant="outline" className="hidden sm:inline-flex" onClick={onChange} disabled={offer.state === 'busy'}>Change something</Button>
                    <Button variant="outline" onClick={onNo} disabled={offer.state === 'busy'}>No</Button>
                </div>
            ) : (
                <div className="text-xs text-muted-foreground">Not done.</div>
            )}
            {offer.state === 'open' && <div className="hidden sm:block text-xs text-muted-foreground">It only does what your account may do, and it goes in the server's History.</div>}
        </div>
    );
}

/**
 * The assistant: a panel on the right (the whole screen on a phone), opened with "Ask" in the top bar.
 * On a server's pages it's about that server.
 */
export default function AssistantPanel() {
    const [open, setOpen] = useAtom(assistantOpenAtom);
    const [path] = useLocation();
    const info = useAssistantInfo();
    const servers = useServersList(10_000);
    const onServer = areaOf(path) === 'server';
    const serverId = onServer ? getCurrentServerId() : null;
    const server = serverId ? servers.data?.servers.find((s) => s.id === serverId) : undefined;
    const key = serverId ?? '';
    const [msgs, setMsgs] = useState<Msg[]>(() => talks.get(key) ?? []);
    const [text, setText] = useState('');
    const [busy, setBusy] = useState(false);
    //the answer while it's being written, and the question it's for (to stop it)
    const [partial, setPartial] = useState('');
    const jobRef = useRef<string | null>(null);
    const listRef = useRef<HTMLDivElement>(null);
    const inputRef = useRef<HTMLInputElement>(null);

    useEffect(() => setMsgs(talks.get(key) ?? []), [key]);
    useEffect(() => { talks.set(key, msgs); }, [msgs, key]);
    useEffect(() => {
        listRef.current?.scrollTo({ top: listRef.current.scrollHeight, behavior: 'smooth' });
    }, [msgs, busy, partial]);
    useEffect(() => {
        if (open) {
            info.mutate();
            setTimeout(() => inputRef.current?.focus(), 50);
        }
    }, [open]);
    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
        window.addEventListener('keydown', onKey);
        return () => window.removeEventListener('keydown', onKey);
    }, [open]);
    if (!open) return null;

    const updateOffer = (id: string, p: Partial<Offer>) => setMsgs((cur) => cur.map((m) => m.offer?.id === id ? { ...m, offer: { ...m.offer, ...p } } : m));

    const ask = async (e?: React.FormEvent) => {
        e?.preventDefault();
        const q = text.trim();
        if (!q || busy) return;
        //open offers are dropped when the conversation goes on
        const next: Msg[] = [...msgs.map((m) => m.offer?.state === 'open' ? { ...m, offer: { ...m.offer, state: 'no' as const } } : m), { role: 'user', text: q }];
        setMsgs(next);
        setText('');
        setBusy(true);
        try {
            //the AI hears what happened with earlier offers, in the person's next message (written into its own answers,
            //small models copy the note instead of calling tools)
            const kept = next.filter((m) => !m.error);
            const history = kept.map((m, n) => {
                const before = m.role === 'user' ? kept[n - 1] : undefined;
                const o = before?.offer;
                const note = o ? `(What happened with the card you showed: ${o.state === 'done'
                    ? (o.results ?? []).map((r) => `${r.line}: ${r.ok ? 'it worked' : `it failed (${r.message})`}`).join('; ')
                    : `${o.lines.join('; ')}: the person didn't do it`}.)\n\n` : '';
                return { role: m.role, text: note + (m.text || (m.offer ? '(a card)' : '')) };
            });
            const { job } = await api<{ job: string }>('POST', '/gmadmin/assistant/ask', { serverId, messages: history });
            jobRef.current = job;
            let out: { done: boolean, error?: string, partial?: string, answer: string, offer: { id: string, lines: string[], cards?: Card[] } | null };
            //word by word: what it has written so far, every moment
            for (;;) {
                await new Promise((r) => setTimeout(r, 600));
                out = await api('GET', `/gmadmin/assistant/jobs/${job}`);
                if (out.done) break;
                setPartial(out.partial ?? '');
            }
            if (out.error) throw new Error(out.error);
            setMsgs((cur) => [...cur, { role: 'assistant', text: out.answer, offer: out.offer ? { ...out.offer, state: 'open' } : undefined }]);
        } catch (error) {
            setMsgs((cur) => [...cur, { role: 'assistant', text: (error as Error).message, error: true }]);
        }
        jobRef.current = null;
        setPartial('');
        setBusy(false);
        info.mutate();
    };
    const doIt = async (offer: Offer) => {
        updateOffer(offer.id, { state: 'busy' });
        try {
            const out = await api<{ results: Result[] }>('POST', '/gmadmin/assistant/run', { id: offer.id });
            updateOffer(offer.id, { state: 'done', results: out.results });
            servers.mutate();
        } catch (error) {
            updateOffer(offer.id, { state: 'done', results: offer.lines.map((line) => ({ line, ok: false, message: (error as Error).message })) });
        }
    };
    const stop = () => {
        if (jobRef.current) api('POST', '/gmadmin/assistant/stop', { job: jobRef.current }).catch(() => { });
    };
    const restart = async (id: string) => {
        try {
            await api('POST', '/fxserver/controls', { action: 'restart' }, { server: id });
        } catch (error) {
            setMsgs((cur) => [...cur, { role: 'assistant', text: (error as Error).message, error: true }]);
        }
    };
    const no = (offer: Offer) => {
        updateOffer(offer.id, { state: 'no' });
        api('POST', '/gmadmin/assistant/no', { id: offer.id }).catch(() => { });
    };
    const change = (offer: Offer) => {
        no(offer);
        inputRef.current?.focus();
    };

    const i = info.data;
    const credits = i?.creditsName ?? 'credits';
    const counts = !i || i.host ? null
        : i.free === null ? 'Unlimited questions'
            : i.cost === 0 ? `${i.left} of ${i.free} free questions left today`
                : <>{i.left} of {i.free} free questions left today · then <Cr n={i.cost} className="align-middle" /> a question</>;
    const sees = !i?.canRead ? 'What you ask goes to the AI the host picked.'
        : serverId ? 'It can see this server\'s settings and console, and they go to the AI the host picked.'
            : 'What you ask goes to the AI the host picked.';

    //on the page itself (not inside the shell, which can be narrower than the screen)
    return createPortal(
        <aside aria-label="Assistant" className="fixed z-40 inset-y-0 right-0 left-0 sm:left-auto sm:w-[min(440px,100%)] bg-card border-l flex flex-col shadow-[-12px_0_40px_rgba(0,0,0,.4)]">
            <div className="flex items-center gap-2 px-4 sm:px-3.5 py-3 border-b">
                <SparklesIcon className="size-[18px] text-violet-300" />
                <b className="flex-1 text-[17px] sm:text-base">Assistant</b>
                {server && <span className="hidden sm:block text-xs text-muted-foreground truncate max-w-[50%]">about {server.name}</span>}
                <Button variant="outline" size="icon" aria-label="Close" className="size-11 sm:size-10" onClick={() => setOpen(false)}><XIcon className="size-4" /></Button>
            </div>
            <div className="px-4 sm:px-3.5 py-2 bg-violet-950 text-violet-200 text-xs">{WARNING}</div>
            <div ref={listRef} className="flex-1 overflow-auto p-4 sm:p-3.5 flex flex-col gap-3">
                {i && !i.allowed && <div className="text-sm text-muted-foreground">{i.why}</div>}
                {msgs.map((m, n) => m.role === 'user' ? (
                    <div key={n} className="self-end max-w-[85%] bg-blue-900 text-white rounded-[12px_12px_4px_12px] px-3 py-2.5 text-sm whitespace-pre-wrap break-words">{m.text}</div>
                ) : (
                    <div key={n} className="self-start w-full flex flex-col gap-3">
                        {m.error ? <div className="text-sm text-red-300 max-w-[92%]">{m.text}</div> : m.text ? <div className="max-w-[92%]"><Answer text={m.text} /></div> : null}
                        {m.offer && <OfferCard offer={m.offer} onDo={() => doIt(m.offer!)} onChange={() => change(m.offer!)} onNo={() => no(m.offer!)} onRestart={restart} />}
                    </div>
                ))}
                {busy && (partial
                    ? <div className="self-start max-w-[92%]" data-partial><Answer text={`${partial}▍`} /></div>
                    : <div className="self-start text-sm text-muted-foreground inline-flex items-center gap-2"><Loader2Icon className="size-4 animate-spin" />Thinking…</div>)}
            </div>
            <form onSubmit={ask} className="border-t px-4 sm:px-3.5 py-3 flex flex-col gap-2">
                <div className="flex gap-2">
                    <input ref={inputRef} aria-label="Ask something" placeholder={serverId ? 'Ask about your server…' : 'Ask…'} value={text} onChange={(e) => setText(e.target.value)}
                        disabled={!i?.allowed} className="flex-1 min-w-0 h-11 rounded-md border bg-background px-3 text-sm" />
                    {busy
                        ? <Button type="button" variant="outline" aria-label="Stop" className="w-11 h-11 p-0" onClick={stop}><SquareIcon className="size-4" /></Button>
                        : <Button type="submit" aria-label="Send" className="w-11 h-11 p-0" disabled={!i?.allowed || !text.trim()}><SendIcon className="size-4" /></Button>}
                </div>
                {i?.allowed && <div className="hidden sm:block text-xs text-muted-foreground">{counts}{counts ? ' · ' : ''}{sees}</div>}
            </form>
        </aside>,
        document.body,
    );
}
