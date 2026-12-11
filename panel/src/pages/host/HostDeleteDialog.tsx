import { useState } from 'react';
import { Link } from 'wouter';
import { LockIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';

const WHERE: Record<string, { text: string, href: string }> = {
    Billing: { text: 'Host area → Payments', href: '/host/credits' },
    'the Assistant': { text: 'Host area → Assistant', href: '/host/assistant' },
};

/**
 * Deleting a host server: one gmAdmin uses can't be deleted (it says what uses it); the others are deleted by typing their name
 */
export default function HostDeleteDialog({ name, usedBy, what, onDelete, onClose }: {
    name: string, usedBy: string | null, what: string, onDelete: (typed: string) => Promise<void>, onClose: () => void,
}) {
    const [typed, setTyped] = useState('');
    const [busy, setBusy] = useState(false);
    const where = usedBy ? WHERE[usedBy] : null;
    const by = usedBy === 'the Assistant' ? 'The Assistant' : usedBy;
    return (
        <Dialog open onOpenChange={(o) => !o && onClose()}>
            <DialogContent className="max-w-[560px]">
                <DialogHeader>
                    <DialogTitle>Delete {name}</DialogTitle>
                    {!usedBy && <DialogDescription>{what} This can't be undone.</DialogDescription>}
                </DialogHeader>
                {usedBy ? (
                    <div className="rounded-xl border border-amber-800 bg-amber-950/60 p-3 flex gap-2.5 items-start text-sm">
                        <LockIcon className="size-[18px] text-amber-300 shrink-0 mt-0.5" />
                        <span>{by} uses it, so it can't be deleted. Turn {usedBy} off first{where ? ` (${where.text})` : ''}, then delete it here.</span>
                    </div>
                ) : (
                    <div className="flex flex-col gap-1.5">
                        <label htmlFor="hd-name" className="text-sm">Type its name to delete it</label>
                        <Input id="hd-name" autoComplete="off" placeholder={name} value={typed} onChange={(e) => setTyped(e.target.value)} />
                        <span className="text-xs text-muted-foreground">Delete only works once the name is typed exactly.</span>
                    </div>
                )}
                <DialogFooter className="gap-2">
                    {usedBy ? <>
                        {where && <Link href={where.href} className="inline-flex items-center h-10 px-4 rounded-md border text-sm font-medium">Go to {where.text.split(' → ')[1]}</Link>}
                        <Button variant="outline" onClick={onClose}>Close</Button>
                    </> : <>
                        <Button variant="outline" onClick={onClose}>Cancel</Button>
                        <Button variant="destructive" disabled={typed.trim() !== name || busy} onClick={async () => { setBusy(true); await onDelete(typed.trim()); setBusy(false); }}>Delete</Button>
                    </>}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
