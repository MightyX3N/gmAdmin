import { Loader2Icon } from 'lucide-react';
import FilesPage from '@/pages/gmadmin/files/FilesPage';
import { FilesTargetContext } from '@/pages/gmadmin/files/filesApi';
import { can, useApp, useAppId } from './appsApi';

/** An app's own files, and its folders on the NAS (the same file manager as servers have) */
export default function AppFilesPage() {
    const id = useAppId();
    const swr = useApp(id, 30_000);
    if (!swr.data) return <div className="flex justify-center py-16"><Loader2Icon className="size-8 animate-spin text-muted-foreground" /></div>;
    const ok = can(swr.data, 'app.files');
    return (
        <FilesTargetContext.Provider value={{ api: '/gmadmin/app-files', route: `/app/${id}/files`, query: `app=${encodeURIComponent(id)}`, perms: { view: ok, write: ok } }}>
            <FilesPage />
        </FilesTargetContext.Provider>
    );
}
