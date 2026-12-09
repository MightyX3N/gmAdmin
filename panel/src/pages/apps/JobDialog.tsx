import { useEffect, useRef, useState } from 'react';
import { CheckCircle2Icon, Loader2Icon, XCircleIcon } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { api } from '@/pages/hosting/api';
import type { Job } from './appsApi';

/**
 * Follows a job on the agent (installing, updating, putting a backup back) until it is done, with what it does
 */
export default function JobDialog({ appId, jobId, title, onClose }: { appId: string, jobId: string | null, title: string, onClose: (ok: boolean) => void }) {
    const [job, setJob] = useState<Job | null>(null);
    const [error, setError] = useState('');
    const logRef = useRef<HTMLPreElement>(null);
    useEffect(() => {
        setJob(null);
        setError('');
        if (!jobId) return;
        let stop = false;
        const poll = async () => {
            while (!stop) {
                try {
                    const j = await api<Job>('GET', `/gmadmin/apps/${appId}/jobs/${jobId}`);
                    if (stop) return;
                    setJob(j);
                    if (j.done) return;
                } catch (e) {
                    setError((e as Error).message);
                    return;
                }
                await new Promise((r) => setTimeout(r, 1500));
            }
        };
        void poll();
        return () => { stop = true; };
    }, [appId, jobId]);
    useEffect(() => { logRef.current?.scrollTo({ top: logRef.current.scrollHeight }); }, [job?.lines.length]);
    const done = !!job?.done || !!error;
    const ok = !!job?.done && !job.error;
    return (
        <Dialog open={!!jobId} onOpenChange={(open) => { if (!open && done) onClose(ok); }}>
            <DialogContent className="max-w-2xl">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription className="flex items-center gap-2">
                        {!done && <><Loader2Icon className="size-4 animate-spin" />{job?.step || 'Starting'}…</>}
                        {ok && <><CheckCircle2Icon className="size-4 text-green-400" />Done.</>}
                        {done && !ok && <><XCircleIcon className="size-4 text-red-400" />{job?.error || error}</>}
                    </DialogDescription>
                </DialogHeader>
                <pre ref={logRef} className="max-h-[50vh] overflow-auto rounded-md bg-black/40 p-3 text-xs whitespace-pre-wrap [overflow-wrap:anywhere]">
                    {(job?.lines ?? []).join('\n') || ' '}
                </pre>
                <DialogFooter>
                    <Button disabled={!done} onClick={() => onClose(ok)}>{done ? 'Close' : 'Working…'}</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
