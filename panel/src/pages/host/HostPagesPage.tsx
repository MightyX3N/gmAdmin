import { useEffect, useState } from 'react';
import { Link } from 'wouter';
import { Loader2Icon, PlusIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { PageHeading, Section, Tag } from '@/components/gm/bits';
import { act, useApi } from '@/pages/hosting/api';

export type SitePage = { id: number, title: string, path: string, mode: 'simple' | 'html' | 'bbcode', inMenu: boolean, sort: number };
type PagesResp = { pages: SitePage[], name: string, landing: 'home' | 'login' };
export const MODE_NAMES = { simple: 'Simple', html: 'HTML', bbcode: 'BBCode' } as const;

/**
 * Host area > Website pages: the public pages anyone can see without logging in
 */
export default function HostPagesPage() {
    const swr = useApi<PagesResp>('/hosting/pages');
    const [name, setName] = useState('');
    useEffect(() => { if (swr.data) setName(swr.data.name); }, [swr.data?.name]);
    const saveSite = async (b: Partial<PagesResp>, msg: string) => { if (await act('PUT', '/hosting/site', b, msg)) swr.mutate(); };
    const where = (p: SitePage) => p.path === '/' ? 'Start page for visitors' : p.inMenu ? 'In the menu' : 'Not in the menu';

    return <>
        <PageHeading
            title="Website pages"
            sub="Public pages anyone can see without logging in."
            actions={<>
                <Link href="/host/pages/new" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium bg-amber-500 hover:bg-amber-400 text-amber-950"><PlusIcon className="size-4 mr-2" />New page</Link>
                <a href="/?site" target="_blank" rel="noopener" className="inline-flex items-center h-10 px-4 rounded-md text-sm font-medium border hover:bg-secondary">View website</a>
            </>}
        />
        {!swr.data ? <div className="flex justify-center py-16"><Loader2Icon className="size-6 animate-spin text-muted-foreground" /></div> : <>
            <Section title="Pages">
                <div className="overflow-x-auto">
                    <table className="w-full text-sm">
                        <thead><tr className="text-left text-muted-foreground [&>th]:font-medium [&>th]:py-2 [&>th]:pr-4"><th>Page</th><th>Address</th><th>Where</th><th>Written in</th><th></th></tr></thead>
                        <tbody>
                            {swr.data.pages.map((p) => (
                                <tr key={p.id} className="border-t [&>td]:py-2.5 [&>td]:pr-4" data-page={p.path}>
                                    <td><Link href={`/host/pages/${p.id}`} className="font-semibold hover:underline">{p.title}</Link></td>
                                    <td className="font-mono text-[12.5px]">{p.path}</td>
                                    <td>{where(p)}</td>
                                    <td><Tag>{MODE_NAMES[p.mode]}</Tag></td>
                                    <td className="text-right"><Link href={`/host/pages/${p.id}`} className="inline-flex items-center h-9 px-3 rounded-md border text-sm font-medium hover:bg-secondary">Edit</Link></td>
                                </tr>
                            ))}
                            {!swr.data.pages.length && <tr><td colSpan={5} className="py-3 text-muted-foreground">No pages yet.</td></tr>}
                        </tbody>
                    </table>
                </div>
            </Section>
            <Section title="Visitors land on">
                <div className="grid gap-3 grid-cols-[repeat(auto-fit,minmax(min(100%,260px),1fr))] max-w-[760px]">
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="site-landing" className="text-sm font-medium">When someone opens the address</label>
                        <select id="site-landing" className="h-10 rounded-md border bg-background px-3 text-sm" value={swr.data.landing}
                            onChange={(e) => saveSite({ landing: e.target.value as any }, 'Saved.')}>
                            <option value="home">The Home page</option>
                            <option value="login">The login page</option>
                        </select>
                    </div>
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="site-name" className="text-sm font-medium">Name at the top of the website</label>
                        <div className="flex gap-2">
                            <Input id="site-name" value={name} placeholder="Game servers" onChange={(e) => setName(e.target.value)} />
                            {name !== swr.data.name && <Button variant="outline" onClick={() => saveSite({ name }, 'Saved.')}>Save</Button>}
                        </div>
                    </div>
                </div>
            </Section>
        </>}
    </>;
}
