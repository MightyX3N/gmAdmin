import { useEffect, useRef, useState } from 'react';
import { Link } from 'wouter';
import { navigate } from 'wouter/use-browser-location';
import { ArrowDownIcon, ArrowUpIcon, ChevronLeftIcon, Loader2Icon, XIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { PageHeading, Section, Segmented } from '@/components/gm/bits';
import { useOpenConfirmDialog } from '@/hooks/dialogs';
import { act, api, useApi } from '@/pages/hosting/api';
import type { SitePage } from './HostPagesPage';

type Mode = SitePage['mode'];
type Block =
    | { type: 'heading', text: string }
    | { type: 'text', text: string }
    | { type: 'picture', url: string, alt?: string }
    | { type: 'button', label: string, href: string }
    | { type: 'plans' }
    | { type: 'games' }
    | { type: 'cards', numbered?: boolean, items: { title: string, text: string }[] };
type PageResp = SitePage & { blocks: Block[], html: string, bbcode: string };

const NEW_BLOCKS: { label: string, make: () => Block }[] = [
    { label: 'Heading', make: () => ({ type: 'heading', text: '' }) },
    { label: 'Text', make: () => ({ type: 'text', text: '' }) },
    { label: 'Picture', make: () => ({ type: 'picture', url: '', alt: '' }) },
    { label: 'Button', make: () => ({ type: 'button', label: '', href: '/login' }) },
    { label: 'Plans & pricing', make: () => ({ type: 'plans' }) },
    { label: 'Game list', make: () => ({ type: 'games' }) },
    { label: 'Cards', make: () => ({ type: 'cards', numbered: false, items: [{ title: '', text: '' }] }) },
];
const BLOCK_NAMES: Record<Block['type'], string> = { heading: 'Heading', text: 'Text', picture: 'Picture', button: 'Button', plans: 'Plans & pricing · automatic', games: 'Game list · automatic', cards: 'Cards' };

function BlockEditor({ block, onChange }: { block: Block, onChange: (b: Block) => void }) {
    if (block.type === 'heading') return <Input aria-label="Heading" className="text-lg font-bold" value={block.text} onChange={(e) => onChange({ ...block, text: e.target.value })} />;
    if (block.type === 'text') return <Textarea aria-label="Text" className="min-h-[90px]" value={block.text} onChange={(e) => onChange({ ...block, text: e.target.value })} />;
    if (block.type === 'picture') return (
        <div className="grid gap-2 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
            <Input aria-label="Picture address" placeholder="https://…/picture.png" value={block.url} onChange={(e) => onChange({ ...block, url: e.target.value })} />
            <Input aria-label="Picture description" placeholder="What it shows (for screen readers)" value={block.alt ?? ''} onChange={(e) => onChange({ ...block, alt: e.target.value })} />
        </div>
    );
    if (block.type === 'button') return (
        <div className="grid gap-2 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
            <Input aria-label="Button text" placeholder="Sign up" value={block.label} onChange={(e) => onChange({ ...block, label: e.target.value })} />
            <Input aria-label="Button link" placeholder="/login" value={block.href} onChange={(e) => onChange({ ...block, href: e.target.value })} />
        </div>
    );
    if (block.type === 'plans') return <div className="text-sm">Shows every plan from Host area → Plans that isn't hidden, with its prices. Nothing to type here. While there are no plans, it and the heading before it aren't shown.</div>;
    if (block.type === 'cards') {
        const setItem = (i: number, p: Partial<{ title: string, text: string }>) => onChange({ ...block, items: block.items.map((it, j) => j === i ? { ...it, ...p } : it) });
        return (
            <div className="flex flex-col gap-2">
                {block.items.map((it, i) => (
                    <div key={i} className="grid gap-2 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))_auto] items-start">
                        <Input aria-label={`Card ${i + 1} title`} placeholder="Title" value={it.title} onChange={(e) => setItem(i, { title: e.target.value })} />
                        <Input aria-label={`Card ${i + 1} text`} placeholder="Text" value={it.text} onChange={(e) => setItem(i, { text: e.target.value })} />
                        <Button type="button" variant="outline" aria-label={`Remove card ${i + 1}`} onClick={() => onChange({ ...block, items: block.items.filter((_, j) => j !== i) })}>Remove</Button>
                    </div>
                ))}
                <div className="flex gap-3 flex-wrap items-center">
                    <Button type="button" variant="outline" onClick={() => onChange({ ...block, items: [...block.items, { title: '', text: '' }] })}>Add a card</Button>
                    <label className="flex gap-2 items-center text-sm"><input type="checkbox" className="size-[18px] accent-blue-600" checked={!!block.numbered} onChange={(e) => onChange({ ...block, numbered: e.target.checked })} />Numbered (steps)</label>
                </div>
            </div>
        );
    }
    return <div className="text-sm">Shows every game accounts can make a server of. Nothing to type here. While there are none, it and the heading before it aren't shown.</div>;
}

/**
 * Host area > Website pages > a page: where it is, and what it says (simple editor, HTML or BBCode), with a live preview
 */
export default function HostPageEditPage({ id }: { id: number | null }) {
    const swr = useApi<PageResp>(id ? `/hosting/pages/${id}` : null);
    const openConfirm = useOpenConfirmDialog();
    const [title, setTitle] = useState('');
    const [path, setPath] = useState('/');
    const [inMenu, setInMenu] = useState(true);
    const [mode, setMode] = useState<Mode>('simple');
    const [blocks, setBlocks] = useState<Block[]>([]);
    const [html, setHtml] = useState('');
    const [bbcode, setBbcode] = useState('');
    const [filled, setFilled] = useState(!id);
    const [saving, setSaving] = useState(false);
    const [preview, setPreview] = useState('');

    useEffect(() => {
        if (!swr.data || filled) return;
        const p = swr.data;
        setTitle(p.title); setPath(p.path); setInMenu(p.inMenu); setMode(p.mode);
        setBlocks(p.blocks); setHtml(p.html); setBbcode(p.bbcode);
        setFilled(true);
    }, [swr.data]);

    //the preview follows the editor (a moment after typing stops)
    const seq = useRef(0);
    useEffect(() => {
        if (!filled) return;
        const mine = ++seq.current;
        const t = setTimeout(async () => {
            try {
                const out = await api<{ html: string }>('POST', '/hosting/pages/preview', { title, path, mode, blocks, html, bbcode });
                if (mine === seq.current) setPreview(out.html);
            } catch { }
        }, 350);
        return () => clearTimeout(t);
    }, [filled, title, path, mode, blocks, html, bbcode]);

    //from the simple editor to HTML or BBCode: the blocks become the text, when that is still empty
    const switchMode = async (to: Mode) => {
        if (to !== 'simple' && mode === 'simple' && blocks.length && !(to === 'html' ? html : bbcode).trim()) {
            try {
                const out = await api<{ text: string }>('POST', '/hosting/pages/convert', { blocks, to });
                if (to === 'html') setHtml(out.text); else setBbcode(out.text);
            } catch { }
        }
        setMode(to);
    };
    const save = async () => {
        setSaving(true);
        const b = { title, path, inMenu, mode, blocks, html, bbcode };
        const out = id ? await act('PUT', `/hosting/pages/${id}`, b, 'Page saved.') : await act<{ id: number }>('POST', '/hosting/pages', b, 'Page added.');
        setSaving(false);
        if (out && !id) navigate(`/host/pages/${(out as { id: number }).id}`, { replace: true });
        if (out && id) swr.mutate();
    };
    const remove = () => openConfirm({
        title: `Delete ${title || 'this page'}?`, message: 'Visitors can no longer open it.', actionLabel: 'Delete page', confirmBtnVariant: 'destructive',
        onConfirm: async () => { if (await act('DELETE', `/hosting/pages/${id}`, undefined, 'Page deleted.')) navigate('/host/pages'); },
    });
    const setBlock = (i: number, b: Block) => setBlocks((list) => list.map((x, n) => n === i ? b : x));
    const moveBlock = (i: number, d: -1 | 1) => setBlocks((list) => {
        const j = i + d;
        if (j < 0 || j >= list.length) return list;
        const c = [...list];
        [c[i], c[j]] = [c[j], c[i]];
        return c;
    });

    if (!filled) return <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div>;
    return <>
        <Link href="/host/pages" className="self-start text-sm text-muted-foreground inline-flex gap-1.5 items-center hover:text-foreground"><ChevronLeftIcon className="size-4" />Website pages</Link>
        <PageHeading
            title={title || 'New page'}
            sub="A public page."
            actions={<>
                {id && <Button variant="outline" className="text-destructive-inline" onClick={remove}>Delete</Button>}
                <Button className="bg-amber-500 hover:bg-amber-400 text-amber-950" onClick={save} disabled={saving}>{saving && <Loader2Icon className="size-4 mr-2 animate-spin" />}Save</Button>
            </>}
        />
        <Section title="Page">
            <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))]">
                <div className="flex flex-col gap-1.5"><label htmlFor="pg-title" className="text-sm font-medium">Title</label><Input id="pg-title" value={title} onChange={(e) => setTitle(e.target.value)} /></div>
                <div className="flex flex-col gap-1.5"><label htmlFor="pg-path" className="text-sm font-medium">Address</label><Input id="pg-path" className="font-mono" value={path} onChange={(e) => setPath(e.target.value)} /></div>
                <div className="flex flex-col gap-1.5"><label htmlFor="pg-menu" className="text-sm font-medium">In the menu</label>
                    <select id="pg-menu" className="h-10 rounded-md border bg-background px-3 text-sm" value={inMenu ? '1' : '0'} onChange={(e) => setInMenu(e.target.value === '1')}>
                        <option value="1">Yes</option><option value="0">No</option>
                    </select>
                </div>
            </div>
        </Section>
        <div className="flex flex-wrap gap-5 items-start">
            <div className="flex-[1_1_420px] min-w-0 flex flex-col gap-3">
                <Segmented label="Write the page in" value={mode} onChange={switchMode} options={[
                    { id: 'simple', label: 'Simple editor' }, { id: 'html', label: 'HTML' }, { id: 'bbcode', label: 'BBCode' },
                ]} />
                {mode === 'simple' ? <>
                    <div className="flex gap-1.5 flex-wrap">
                        {NEW_BLOCKS.map((n) => <Button key={n.label} variant="outline" size="sm" onClick={() => setBlocks((l) => [...l, n.make()])}>{n.label}</Button>)}
                    </div>
                    {blocks.map((b, i) => (
                        <div key={i} className="rounded-xl border bg-background p-3 flex flex-col gap-2" data-block={b.type}>
                            <div className="flex items-center gap-1">
                                <span className="text-xs text-muted-foreground flex-1">{BLOCK_NAMES[b.type]}</span>
                                <Button variant="ghost" size="icon" className="size-8" aria-label="Move up" onClick={() => moveBlock(i, -1)} disabled={i === 0}><ArrowUpIcon className="size-4" /></Button>
                                <Button variant="ghost" size="icon" className="size-8" aria-label="Move down" onClick={() => moveBlock(i, 1)} disabled={i === blocks.length - 1}><ArrowDownIcon className="size-4" /></Button>
                                <Button variant="ghost" size="icon" className="size-8" aria-label="Remove" onClick={() => setBlocks((l) => l.filter((_, n) => n !== i))}><XIcon className="size-4" /></Button>
                            </div>
                            <BlockEditor block={b} onChange={(nb) => setBlock(i, nb)} />
                        </div>
                    ))}
                    {!blocks.length && <div className="text-sm text-muted-foreground">Add a heading, text, a picture or a button above.</div>}
                </> : mode === 'html' ? <>
                    <Textarea aria-label="HTML" className="font-mono text-[13px] min-h-[320px]" spellCheck={false} value={html} onChange={(e) => setHtml(e.target.value)} />
                    <p className="text-xs text-muted-foreground m-0"><code>&lt;gm-plans&gt;&lt;/gm-plans&gt;</code> shows the plans and prices, <code>&lt;gm-games&gt;&lt;/gm-games&gt;</code> the games.</p>
                </> : <>
                    <Textarea aria-label="BBCode" className="font-mono text-[13px] min-h-[320px]" spellCheck={false} value={bbcode} onChange={(e) => setBbcode(e.target.value)} />
                    <p className="text-xs text-muted-foreground m-0"><code>[h1] [h2] [b] [i] [u] [url=…] [img] [list][*] [center] [quote] [hr] [button=/link]</code>, and <code>[plans]</code> and <code>[games]</code> that fill themselves.</p>
                </>}
            </div>
            <div className="flex-[1_1_320px] min-w-0 rounded-xl border overflow-hidden flex flex-col">
                <div className="text-xs text-muted-foreground px-3 py-2 border-b bg-card">Preview</div>
                <iframe title="Preview" sandbox="" srcDoc={preview} className="w-full min-h-[520px] bg-[#18181b]" />
            </div>
        </div>
    </>;
}
