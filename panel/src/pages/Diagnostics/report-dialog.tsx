import { useEffect, useState } from 'react';
import {
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
} from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { DownloadIcon, Loader2 } from 'lucide-react';
import { ApiTimeout, useBackendApi } from '@/hooks/fetch';
import TxAnchor from '@/components/TxAnchor';

const ISSUES_URL = 'https://github.com/MightyX3N/gmAdmin/issues';

type ReportResponse =
    | { report: unknown }
    | { error: string };

interface ReportDialogProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}

const InfoContent = () => (
    <div className="space-y-4 text-sm">
        <p>
            Downloads a file with everything needed to look into a problem with this server. Nothing is sent anywhere:
            attach the file to an issue on <TxAnchor href={ISSUES_URL}>github.com/MightyX3N/gmAdmin/issues</TxAnchor> if you want help.
        </p>
        <div>
            <h4 className="font-semibold">In the file</h4>
            <ul className="list-disc list-inside ml-4 space-y-1">
                <li>The Diagnostics page data</li>
                <li>Recent gmAdmin, live console and server logs</li>
                <li>Environment variables</li>
                <li>Server performance data and player database statistics</li>
                <li>This server's settings and the list of admins</li>
                <li>The list of files in the server's folder, and its config files</li>
            </ul>
        </div>
        <div>
            <h4 className="font-semibold">Hidden in the file</h4>
            <p>
                Passwords, the Discord bot token, the Steam Web API key, the game server token, secrets in startup arguments,
                and environment variables named like keys or passwords. IP addresses in the logs are masked.
                Look through the file before posting it publicly.
            </p>
        </div>
    </div>
);

const download = (report: unknown) => {
    const blob = new Blob([JSON.stringify(report, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `gmadmin-diagnostics-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
};

export function ReportDialog({ open, onOpenChange }: ReportDialogProps) {
    const [isLoading, setIsLoading] = useState(false);
    const [done, setDone] = useState(false);
    const [error, setError] = useState('');

    useEffect(() => {
        if (open) {
            setIsLoading(false);
            setDone(false);
            setError('');
        }
    }, [open]);

    const reportApi = useBackendApi<ReportResponse>({
        method: 'POST',
        path: '/diagnostics/sendReport',
    });

    const handleDownload = () => {
        setIsLoading(true);
        setError('');
        reportApi({
            //NOTE: in NUI, empty bodies become GET requests even if you specify POST
            data: { bugfix: true },
            timeout: ApiTimeout.LONG,
            success: (data) => {
                if ('report' in data) {
                    download(data.report);
                    setDone(true);
                } else {
                    setError(data.error);
                }
            },
            error: (err) => setError(err),
            finally: () => setIsLoading(false),
        });
    };

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent className="max-w-2xl max-h-[90vh] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Download diagnostics report</DialogTitle>
                </DialogHeader>
                <div className="py-2">
                    {isLoading ? (
                        <div className="flex items-center gap-2 text-sm"><Loader2 className="size-4 animate-spin" />Collecting the data...</div>
                    ) : done ? (
                        <p className="text-sm">
                            The report was downloaded. To get help, attach it to an issue on{' '}
                            <TxAnchor href={ISSUES_URL}>github.com/MightyX3N/gmAdmin/issues</TxAnchor>.
                        </p>
                    ) : error ? (
                        <p className="text-sm text-destructive">{error}</p>
                    ) : <InfoContent />}
                </div>
                <DialogFooter>
                    <Button variant="outline" onClick={() => onOpenChange(false)}>Close</Button>
                    {!isLoading && !done && (
                        <Button onClick={handleDownload}><DownloadIcon className="size-4 mr-2" />Download report</Button>
                    )}
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
