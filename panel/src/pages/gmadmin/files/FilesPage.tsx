import { Tag } from '@/components/gm/bits';
import { useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useSearch } from "wouter";
import {
    ArchiveIcon, ArrowDownIcon, ArrowUpIcon, ChevronRightIcon, CopyIcon, DownloadIcon, FileIcon, FilePlusIcon,
    FileTextIcon, LockIcon, FolderIcon, FolderInputIcon, FolderOpenIcon, FolderPlusIcon, FolderUpIcon, HardDriveIcon,
    Link2Icon, Loader2Icon, MoreVerticalIcon, PackageOpenIcon, PencilIcon, RefreshCwIcon, SearchIcon, Trash2Icon,
    UploadIcon, XIcon,
} from "lucide-react";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useAdminPerms } from "@/hooks/auth";
import { useOpenConfirmDialog, useOpenPromptDialog } from "@/hooks/dialogs";
import { txToast } from "@/components/TxToaster";
import { cn } from "@/lib/utils";
import { formatBytes, useGmGet, useGmPost } from "../api";
import FileEditor from "./FileEditor";
import UnauthorizedPage from "@/pages/UnauthorizedPage";
import {
    baseName, downloadUrl, isArchive, joinPath, parentPath, readDroppedItems, useFilesTarget, useUploader, withQuery,
    type DroppedFile, type FileEntry, type ListResp,
} from "./filesApi";

type SortKey = 'name' | 'size' | 'mtime';
type UploadItem = {
    id: number;
    name: string;
    size: number;
    sent: number;
    state: 'waiting' | 'uploading' | 'done' | 'error';
    error?: string;
};

const TEXT_EXTS = [
    '.txt', '.cfg', '.lua', '.json', '.ini', '.yml', '.yaml', '.toml', '.properties', '.md', '.log', '.vdf',
    '.xml', '.html', '.htm', '.css', '.js', '.ts', '.sh', '.bat', '.conf', '.env', '.csv', '.sql', '.py',
    '.vmt', '.nut', '.inc', '.sp', '.cs', '.gitignore',
];
const isProbablyText = (name: string) => {
    const lower = name.toLowerCase();
    return TEXT_EXTS.some((ext) => lower.endsWith(ext)) || !lower.includes('.');
};

const formatDate = (ms?: number) => {
    if (!ms) return '';
    const d = new Date(ms);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    return sameDay
        ? d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' })
        : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};

const entryIcon = (entry: FileEntry) => {
    if (entry.type === 'dir') return <FolderIcon className="size-5 shrink-0 text-accent" />;
    if (isArchive(entry.name)) return <ArchiveIcon className="size-5 shrink-0 text-warning-inline" />;
    if (isProbablyText(entry.name)) return <FileTextIcon className="size-5 shrink-0 text-info" />;
    return <FileIcon className="size-5 shrink-0 text-muted-foreground" />;
};


/**
 * MARK: Folder picker (move/copy)
 */
function FolderPickerDialog({ open, title, actionLabel, startPath, onPick, onClose }: {
    open: boolean;
    title: string;
    actionLabel: string;
    startPath: string;
    onPick: (dest: string) => void;
    onClose: () => void;
}) {
    const [current, setCurrent] = useState(startPath);
    useEffect(() => { if (open) setCurrent(startPath) }, [open, startPath]);
    const target = useFilesTarget();
    const listSwr = useGmGet<ListResp>(open ? `${target.api}/list?${withQuery(target, `path=${encodeURIComponent(current)}`)}` : null);
    const folders = (listSwr.data?.entries ?? [])
        .filter((e) => e.type === 'dir')
        .sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const crumbs = current ? current.split('/') : [];

    return (
        <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    <DialogDescription>Choose the folder to put them in.</DialogDescription>
                </DialogHeader>
                <div className="flex flex-wrap items-center gap-1 text-sm">
                    <button className="hover:underline text-accent" onClick={() => setCurrent('')}>server</button>
                    {crumbs.map((c, i) => (
                        <span key={i} className="flex items-center gap-1">
                            <ChevronRightIcon className="size-3.5 text-muted-foreground" />
                            <button className="hover:underline text-accent" onClick={() => setCurrent(crumbs.slice(0, i + 1).join('/'))}>{c}</button>
                        </span>
                    ))}
                </div>
                <div className="border rounded-md h-72 overflow-y-auto">
                    {current && (
                        <button
                            className="flex items-center gap-2 w-full px-3 py-2 text-left hover:bg-secondary/60 border-b"
                            onClick={() => setCurrent(parentPath(current))}
                        >
                            <FolderUpIcon className="size-4 text-muted-foreground" /> ..
                        </button>
                    )}
                    {listSwr.isLoading ? (
                        <div className="flex items-center justify-center h-40 text-muted-foreground">
                            <Loader2Icon className="size-5 animate-spin" />
                        </div>
                    ) : !folders.length ? (
                        <div className="p-6 text-center text-sm text-muted-foreground">No folders in here.</div>
                    ) : folders.map((f) => (
                        <button
                            key={f.name}
                            className="flex items-center gap-2 w-full px-3 py-2 text-left hover:bg-secondary/60"
                            onClick={() => setCurrent(joinPath(current, f.name))}
                        >
                            <FolderIcon className="size-4 text-accent shrink-0" />
                            <span className="truncate">{f.name}</span>
                        </button>
                    ))}
                </div>
                <DialogFooter className="gap-2">
                    <div className="text-xs text-muted-foreground font-mono self-center mr-auto truncate">/{current}</div>
                    <Button variant="outline" onClick={onClose}>Cancel</Button>
                    <Button onClick={() => onPick(current)}>{actionLabel} here</Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}


/**
 * MARK: Page
 */
export default function FilesPage() {
    const [, navigate] = useLocation();
    const search = useSearch();
    const params = new URLSearchParams(search);
    const currentPath = joinPath(params.get('path') ?? '');
    const editPath = params.get('edit');

    const { hasPerm } = useAdminPerms();
    const target = useFilesTarget();
    const mayWrite = target.perms ? target.perms.write : hasPerm('server.files.write');
    const canView = target.perms ? target.perms.view : mayWrite || hasPerm('server.files.view');
    const listSwr = useGmGet<ListResp>(canView ? `${target.api}/list?${withQuery(target, `path=${encodeURIComponent(currentPath)}`)}` : null);
    //inside a read-only shared folder (or a temporary one) nothing can be changed
    const canWrite = mayWrite && listSwr.data?.canWrite !== false;
    const inMount = listSwr.data?.mount;
    const post = useGmPost();
    const upload = useUploader();
    const openConfirmDialog = useOpenConfirmDialog();
    const openPromptDialog = useOpenPromptDialog();

    const [filter, setFilter] = useState('');
    const [sort, setSort] = useState<{ key: SortKey, desc: boolean }>({ key: 'name', desc: false });
    const [selected, setSelected] = useState<Set<string>>(new Set());
    const [picker, setPicker] = useState<{ action: 'move' | 'copy', paths: string[] } | null>(null);
    const [uploads, setUploads] = useState<UploadItem[]>([]);
    const [dragOver, setDragOver] = useState(false);
    const [busy, setBusy] = useState(false);
    const dragDepth = useRef(0);
    const uploadIdRef = useRef(0);
    const fileInputRef = useRef<HTMLInputElement>(null);
    const folderInputRef = useRef<HTMLInputElement>(null);

    //Reset selection when the folder changes
    useEffect(() => {
        setSelected(new Set());
        setFilter('');
    }, [currentPath]);

    const goTo = (p: string) => navigate(p ? `${target.route}?path=${encodeURIComponent(p)}` : target.route);
    const openEditor = (p: string) => navigate(`${target.route}?path=${encodeURIComponent(parentPath(p))}&edit=${encodeURIComponent(p)}`);

    const entries = useMemo(() => {
        const list = listSwr.data?.entries ?? [];
        const term = filter.trim().toLowerCase();
        const filtered = term ? list.filter((e) => e.name.toLowerCase().includes(term)) : list;
        const dir = sort.desc ? -1 : 1;
        return [...filtered].sort((a, b) => {
            if (a.type !== b.type) return a.type === 'dir' ? -1 : 1;
            if (sort.key === 'size') return ((a.size ?? 0) - (b.size ?? 0)) * dir;
            if (sort.key === 'mtime') return ((a.mtime ?? 0) - (b.mtime ?? 0)) * dir;
            return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: 'base' }) * dir;
        });
    }, [listSwr.data, filter, sort]);

    const selectedPaths = [...selected].map((name) => joinPath(currentPath, name));
    const allSelected = entries.length > 0 && entries.every((e) => selected.has(e.name));
    const toggleAll = () => setSelected(allSelected ? new Set() : new Set(entries.map((e) => e.name)));
    const toggleOne = (name: string) => setSelected((prev) => {
        const next = new Set(prev);
        if (next.has(name)) next.delete(name); else next.add(name);
        return next;
    });

    const refresh = () => listSwr.mutate();
    const runAction = async (action: string, body: any, successMsg?: string) => {
        setBusy(true);
        const resp = await post(`${target.api}/${action}${target.query ? `?${target.query}` : ''}`, body, successMsg);
        setBusy(false);
        refresh();
        return resp;
    };

    //MARK: Actions
    const openEntry = (entry: FileEntry) => {
        const p = joinPath(currentPath, entry.name);
        if (entry.type === 'dir') return goTo(p);
        openEditor(p);
    };
    const newFolder = () => openPromptDialog({
        title: 'New folder',
        placeholder: 'Folder name',
        required: true,
        submitLabel: 'Create',
        onSubmit: (name) => runAction('mkdir', { path: currentPath, name: name.trim() }),
    });
    const newFile = () => openPromptDialog({
        title: 'New file',
        placeholder: 'File name, like settings.cfg',
        required: true,
        submitLabel: 'Create',
        onSubmit: async (name) => {
            const resp = await runAction('newfile', { path: currentPath, name: name.trim() });
            if (resp?.path) openEditor(resp.path);
        },
    });
    const rename = (entry: FileEntry) => openPromptDialog({
        title: `Rename ${entry.type === 'dir' ? 'folder' : 'file'}`,
        placeholder: entry.name,
        defaultValue: entry.name,
        required: true,
        submitLabel: 'Rename',
        onSubmit: (name) => runAction('rename', { path: joinPath(currentPath, entry.name), name: name.trim() }),
    });
    const remove = (paths: string[]) => openConfirmDialog({
        title: paths.length === 1 ? `Delete ${baseName(paths[0])}` : `Delete ${paths.length} items`,
        message: paths.length === 1
            ? <>Delete <strong>{baseName(paths[0])}</strong>? If it's a folder, everything in it is deleted too. This can't be undone.</>
            : <>Delete the {paths.length} selected items? Folders are deleted with everything in them. This can't be undone.</>,
        actionLabel: 'Delete',
        confirmBtnVariant: 'destructive',
        onConfirm: async () => {
            const resp = await runAction('delete', { paths }, paths.length === 1 ? `Deleted ${baseName(paths[0])}` : `Deleted ${paths.length} items`);
            if (resp) setSelected(new Set());
        },
    });
    const compress = (paths: string[]) => openPromptDialog({
        title: 'Compress to zip',
        placeholder: 'archive.zip',
        defaultValue: paths.length === 1 ? `${baseName(paths[0])}.zip` : 'archive.zip',
        submitLabel: 'Compress',
        onSubmit: async (name) => {
            const resp = await runAction('compress', { paths, name: name.trim() }, 'Compressed');
            if (resp) setSelected(new Set());
        },
    });
    const extract = (entry: FileEntry) => runAction(
        'extract',
        { path: joinPath(currentPath, entry.name) },
        `Extracted ${entry.name}`,
    );
    const pickDone = async (dest: string) => {
        if (!picker) return;
        const { action, paths } = picker;
        setPicker(null);
        const resp = await runAction(action, { paths, dest }, `${action === 'move' ? 'Moved' : 'Copied'} ${paths.length === 1 ? baseName(paths[0]) : `${paths.length} items`}`);
        if (resp) setSelected(new Set());
    };
    const download = (paths: string[]) => {
        const a = document.createElement('a');
        a.href = downloadUrl(target, paths);
        a.download = '';
        document.body.appendChild(a);
        a.click();
        a.remove();
    };

    //MARK: Uploads
    const startUploads = async (files: DroppedFile[]) => {
        if (!files.length) return;
        if (!canWrite) {
            txToast.error('You don\'t have permission to change the server files.');
            return;
        }
        const targetDir = currentPath;
        //Ask before replacing files that are already in this folder
        const existing = new Set((listSwr.data?.entries ?? []).map((e) => e.name));
        const clashes = files.filter((f) => existing.has(f.relPath.split('/')[0]));
        const go = async () => {
            const items = files.map((f) => ({
                id: ++uploadIdRef.current,
                name: f.relPath,
                size: f.file.size,
                sent: 0,
                state: 'waiting' as const,
            }));
            setUploads((prev) => [...prev.filter((u) => u.state !== 'done'), ...items]);
            const update = (id: number, patch: Partial<UploadItem>) => setUploads((prev) => prev.map((u) => u.id === id ? { ...u, ...patch } : u));
            for (let i = 0; i < files.length; i++) {
                const item = items[i];
                update(item.id, { state: 'uploading' });
                try {
                    await upload(files[i].file, joinPath(targetDir, files[i].relPath), {
                        onProgress: (sent) => update(item.id, { sent }),
                    });
                    update(item.id, { state: 'done', sent: item.size });
                } catch (error) {
                    update(item.id, { state: 'error', error: (error as Error).message });
                }
                if (i % 10 === 9) refresh();
            }
            refresh();
        };
        if (clashes.length) {
            openConfirmDialog({
                title: 'Replace files?',
                message: clashes.length === 1
                    ? <><strong>{clashes[0].relPath.split('/')[0]}</strong> is already in this folder. Replace it?</>
                    : <>{clashes.length} of the files are already in this folder. Replace them?</>,
                actionLabel: 'Replace',
                confirmBtnVariant: 'destructive',
                onConfirm: go,
            });
        } else {
            go();
        }
    };
    const onFilesChosen = (list: FileList | null) => {
        if (!list) return;
        const files = Array.from(list).map((file) => ({
            file,
            relPath: (file as any).webkitRelativePath || file.name,
        }));
        startUploads(files);
    };

    //Drag and drop anywhere on the page
    const onDragEnter = (e: React.DragEvent) => {
        if (!e.dataTransfer.types.includes('Files')) return;
        e.preventDefault();
        dragDepth.current++;
        setDragOver(true);
    };
    const onDragLeave = () => {
        dragDepth.current = Math.max(0, dragDepth.current - 1);
        if (!dragDepth.current) setDragOver(false);
    };
    const onDrop = async (e: React.DragEvent) => {
        e.preventDefault();
        dragDepth.current = 0;
        setDragOver(false);
        try {
            startUploads(await readDroppedItems(e.dataTransfer));
        } catch (error) {
            txToast.error({ title: 'Could not read the dropped files', msg: (error as Error).message });
        }
    };

    if (!canView) {
        return <UnauthorizedPage pageName="Files" permission="server.files.view" />;
    }

    //The editor replaces the list while a file is open
    if (editPath) {
        return (
            <FileEditor
                key={editPath}
                filePath={joinPath(editPath)}
                canWrite={canWrite}
                onClose={() => goTo(parentPath(joinPath(editPath)))}
            />
        );
    }

    const crumbs = currentPath ? currentPath.split('/') : [];
    const sortBtn = (key: SortKey, label: string, className?: string) => (
        <button
            className={cn("flex items-center gap-1 hover:text-primary", className)}
            onClick={() => setSort((s) => ({ key, desc: s.key === key ? !s.desc : key !== 'name' }))}
        >
            {label}
            {sort.key === key && (sort.desc ? <ArrowDownIcon className="size-3" /> : <ArrowUpIcon className="size-3" />)}
        </button>
    );
    const activeUploads = uploads.filter((u) => u.state === 'waiting' || u.state === 'uploading');

    return (
        <div
            className="w-full flex flex-col gap-4 px-2 md:px-0 relative"
            onDragEnter={onDragEnter}
            onDragOver={(e) => e.dataTransfer.types.includes('Files') && e.preventDefault()}
            onDragLeave={onDragLeave}
            onDrop={onDrop}
        >
            <PageHeader title="Files" icon={<HardDriveIcon />} />
            {inMount && (
                <div className="rounded-xl border border-blue-800 bg-blue-950 px-3 py-2.5 text-sm flex gap-2.5 items-center" data-testid="mount-banner">
                    <LockIcon className="size-4 text-blue-200 shrink-0" />
                    <span>{inMount.temp ? <>A temporary folder: emptied every time it starts, and only the server itself uses what is in it.</>
                        : inMount.readOnly ? <>Read-only: <b>{inMount.name}</b>, shared by the host. {target.query ? 'The app' : 'The server'} can read it; nothing here can be changed, added or deleted.</>
                            : canWrite ? <><b>{inMount.name}</b>, shared by the host: what you change here changes for everyone who has it.</>
                                : <><b>{inMount.name}</b>, shared by the host. It can't be changed from here.</>}</span>
                </div>
            )}

            {/* Path and toolbar */}
            <div className="flex flex-wrap items-center gap-2">
                <nav className="flex flex-wrap items-center gap-1 text-sm grow basis-72 min-w-0">
                    <button
                        className={cn("font-medium hover:underline", crumbs.length ? "text-accent" : "text-primary")}
                        onClick={() => goTo('')}
                    >server</button>
                    {crumbs.map((c, i) => (
                        <span key={i} className="flex items-center gap-1 min-w-0">
                            <ChevronRightIcon className="size-3.5 text-muted-foreground shrink-0" />
                            <button
                                className={cn("hover:underline truncate", i === crumbs.length - 1 ? "text-primary font-medium" : "text-accent")}
                                onClick={() => goTo(crumbs.slice(0, i + 1).join('/'))}
                            >{c}</button>
                        </span>
                    ))}
                </nav>
                <div className="flex flex-wrap items-center gap-2">
                    {canWrite && (<>
                        <Button size="sm" variant="outline" onClick={newFolder}>
                            <FolderPlusIcon className="size-4 mr-1" /> New folder
                        </Button>
                        <Button size="sm" variant="outline" onClick={newFile}>
                            <FilePlusIcon className="size-4 mr-1" /> New file
                        </Button>
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <Button size="sm"><UploadIcon className="size-4 mr-1" /> Upload</Button>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                <DropdownMenuItem onClick={() => fileInputRef.current?.click()}>
                                    <FileIcon className="size-4 mr-2" /> Files
                                </DropdownMenuItem>
                                <DropdownMenuItem onClick={() => folderInputRef.current?.click()}>
                                    <FolderIcon className="size-4 mr-2" /> A folder
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </>)}
                    <Button size="sm" variant="ghost" onClick={refresh} aria-label="Refresh">
                        <RefreshCwIcon className={cn("size-4", (listSwr.isValidating || busy) && "animate-spin")} />
                    </Button>
                </div>
                <input ref={fileInputRef} type="file" multiple hidden onChange={(e) => { onFilesChosen(e.target.files); e.target.value = ''; }} />
                <input
                    ref={folderInputRef}
                    type="file"
                    hidden
                    {...{ webkitdirectory: '', directory: '' } as any}
                    onChange={(e) => { onFilesChosen(e.target.files); e.target.value = ''; }}
                />
            </div>

            {/* Filter, or the actions for the selection */}
            {selected.size ? (
                <div className="flex flex-wrap items-center gap-2 rounded-md border bg-secondary/40 px-3 py-2">
                    <span className="text-sm font-medium mr-2">{selected.size} selected</span>
                    <Button size="xs" variant="outline" onClick={() => download(selectedPaths)}>
                        <DownloadIcon className="size-3.5 mr-1" /> Download
                    </Button>
                    {canWrite && (<>
                        <Button size="xs" variant="outline" onClick={() => setPicker({ action: 'move', paths: selectedPaths })}>
                            <FolderInputIcon className="size-3.5 mr-1" /> Move
                        </Button>
                        <Button size="xs" variant="outline" onClick={() => setPicker({ action: 'copy', paths: selectedPaths })}>
                            <CopyIcon className="size-3.5 mr-1" /> Copy
                        </Button>
                        <Button size="xs" variant="outline" onClick={() => compress(selectedPaths)}>
                            <ArchiveIcon className="size-3.5 mr-1" /> Compress
                        </Button>
                        <Button size="xs" variant="outline-destructive" onClick={() => remove(selectedPaths)}>
                            <Trash2Icon className="size-3.5 mr-1" /> Delete
                        </Button>
                    </>)}
                    <Button size="xs" variant="ghost" className="ml-auto" onClick={() => setSelected(new Set())}>
                        <XIcon className="size-3.5 mr-1" /> Clear
                    </Button>
                </div>
            ) : (
                <div className="relative max-w-xl">
                    <SearchIcon className="absolute left-2.5 top-1/2 -translate-y-1/2 size-4 text-muted-foreground" />
                    <Input className="pl-8" placeholder="Filter this folder" value={filter} onChange={(e) => setFilter(e.target.value)} />
                </div>
            )}

            {/* The list */}
            <Card className="overflow-hidden">
                <div className="flex items-center gap-3 px-3 py-2 border-b text-xs font-semibold text-muted-foreground select-none">
                    <Checkbox checked={allSelected} onCheckedChange={toggleAll} aria-label="Select all" disabled={!entries.length} />
                    {sortBtn('name', 'Name', 'grow')}
                    {sortBtn('size', 'Size', 'w-20 justify-end hidden sm:flex')}
                    {sortBtn('mtime', 'Modified', 'w-28 justify-end hidden md:flex')}
                    <div className="w-8" />
                </div>
                {currentPath && (
                    <button
                        className="flex items-center gap-3 w-full px-3 py-2 border-b text-left hover:bg-secondary/40"
                        onClick={() => goTo(parentPath(currentPath))}
                    >
                        <div className="w-4" />
                        <FolderUpIcon className="size-5 text-muted-foreground" />
                        <span className="text-muted-foreground">..</span>
                    </button>
                )}
                {listSwr.isLoading ? (
                    <div className="flex items-center justify-center p-10 text-muted-foreground">
                        <Loader2Icon className="size-6 animate-spin mr-2" /> Loading...
                    </div>
                ) : listSwr.error ? (
                    <div className="p-8 text-center text-destructive-inline">{listSwr.error.message}</div>
                ) : !entries.length ? (
                    <div className="flex flex-col items-center gap-2 p-10 text-center text-muted-foreground">
                        <FolderOpenIcon className="size-8" />
                        {filter ? 'Nothing here matches the filter.' : canWrite ? 'This folder is empty. Drop files here to upload them.' : 'This folder is empty.'}
                    </div>
                ) : entries.map((entry) => {
                    const p = joinPath(currentPath, entry.name);
                    const isSel = selected.has(entry.name);
                    return (
                        <div
                            key={entry.name}
                            className={cn(
                                "flex items-center gap-3 px-3 py-1.5 border-b last:border-b-0 hover:bg-secondary/40",
                                isSel && "bg-secondary/60",
                            )}
                        >
                            <Checkbox checked={isSel} onCheckedChange={() => toggleOne(entry.name)} aria-label={`Select ${entry.name}`} />
                            <button
                                className="flex items-center gap-2.5 grow min-w-0 text-left py-0.5"
                                onClick={() => openEntry(entry)}
                                title={entry.name}
                            >
                                {entryIcon(entry)}
                                <span className={cn("truncate", entry.broken && "line-through text-muted-foreground")}>{entry.name}</span>
                                {entry.link && <Link2Icon className="size-3.5 shrink-0 text-muted-foreground" />}
                                {entry.mount && <>
                                    {entry.mount.temp ? <Tag>Temporary</Tag> : entry.mount.readOnly ? <Tag tone="blue"><LockIcon className="size-3 mr-1" />Read-only</Tag> : <Tag tone="amber">Shared</Tag>}
                                    <span className="text-xs text-muted-foreground truncate hidden sm:inline" data-mount={entry.name}>{entry.mount.temp ? 'Emptied every time it starts' : `${entry.mount.name} · shared by the host`}</span>
                                </>}
                            </button>
                            <div className="w-20 text-right text-sm text-muted-foreground hidden sm:block">
                                {entry.type === 'file' ? formatBytes(entry.size) : ''}
                            </div>
                            <div className="w-28 text-right text-sm text-muted-foreground hidden md:block">{formatDate(entry.mtime)}</div>
                            <DropdownMenu>
                                <DropdownMenuTrigger asChild>
                                    <Button size="icon" variant="ghost" className="size-8 shrink-0" aria-label={`Actions for ${entry.name}`}>
                                        <MoreVerticalIcon className="size-4" />
                                    </Button>
                                </DropdownMenuTrigger>
                                <DropdownMenuContent align="end">
                                    {entry.type === 'dir' ? (
                                        <DropdownMenuItem onClick={() => goTo(p)}><FolderOpenIcon className="size-4 mr-2" /> Open</DropdownMenuItem>
                                    ) : (
                                        <DropdownMenuItem onClick={() => openEditor(p)}><PencilIcon className="size-4 mr-2" /> {canWrite ? 'Edit' : 'View'}</DropdownMenuItem>
                                    )}
                                    <DropdownMenuItem onClick={() => download([p])}>
                                        <DownloadIcon className="size-4 mr-2" /> Download{entry.type === 'dir' ? ' as zip' : ''}
                                    </DropdownMenuItem>
                                    {canWrite && !entry.mount && (<>
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem onClick={() => rename(entry)}><PencilIcon className="size-4 mr-2" /> Rename</DropdownMenuItem>
                                        <DropdownMenuItem onClick={() => setPicker({ action: 'move', paths: [p] })}><FolderInputIcon className="size-4 mr-2" /> Move</DropdownMenuItem>
                                        <DropdownMenuItem onClick={() => setPicker({ action: 'copy', paths: [p] })}><CopyIcon className="size-4 mr-2" /> Copy</DropdownMenuItem>
                                        {entry.type === 'file' && isArchive(entry.name) ? (
                                            <DropdownMenuItem onClick={() => extract(entry)}><PackageOpenIcon className="size-4 mr-2" /> Extract</DropdownMenuItem>
                                        ) : (
                                            <DropdownMenuItem onClick={() => compress([p])}><ArchiveIcon className="size-4 mr-2" /> Compress</DropdownMenuItem>
                                        )}
                                        <DropdownMenuSeparator />
                                        <DropdownMenuItem className="text-destructive-inline" onClick={() => remove([p])}>
                                            <Trash2Icon className="size-4 mr-2" /> Delete
                                        </DropdownMenuItem>
                                    </>)}
                                </DropdownMenuContent>
                            </DropdownMenu>
                        </div>
                    );
                })}
            </Card>

            {/* Uploads */}
            {uploads.length > 0 && (
                <Card className="fixed bottom-4 right-4 z-40 w-[min(24rem,calc(100vw-2rem))] shadow-lg overflow-hidden">
                    <div className="flex items-center justify-between px-3 py-2 border-b">
                        <span className="text-sm font-medium">
                            {activeUploads.length
                                ? `Uploading ${activeUploads.length} file${activeUploads.length === 1 ? '' : 's'}...`
                                : 'Uploads finished'}
                        </span>
                        {!activeUploads.length && (
                            <Button size="icon" variant="ghost" className="size-7" onClick={() => setUploads([])} aria-label="Close">
                                <XIcon className="size-4" />
                            </Button>
                        )}
                    </div>
                    <div className="max-h-64 overflow-y-auto">
                        {uploads.map((u) => (
                            <div key={u.id} className="px-3 py-1.5 border-b last:border-b-0 text-sm">
                                <div className="flex items-center justify-between gap-2">
                                    <span className="truncate" title={u.name}>{u.name}</span>
                                    <span className={cn(
                                        "shrink-0 text-xs",
                                        u.state === 'error' ? "text-destructive-inline" : "text-muted-foreground",
                                    )}>
                                        {u.state === 'done' ? 'Done'
                                            : u.state === 'error' ? 'Failed'
                                                : u.state === 'waiting' ? 'Waiting'
                                                    : `${u.size ? Math.floor(u.sent / u.size * 100) : 0}%`}
                                    </span>
                                </div>
                                {u.state === 'uploading' && (
                                    <div className="h-1 mt-1 rounded bg-secondary overflow-hidden">
                                        <div className="h-full bg-accent transition-all" style={{ width: `${u.size ? u.sent / u.size * 100 : 0}%` }} />
                                    </div>
                                )}
                                {u.error && <div className="text-xs text-destructive-inline">{u.error}</div>}
                            </div>
                        ))}
                    </div>
                </Card>
            )}

            {/* Drop overlay */}
            {dragOver && canWrite && (
                <div className="absolute inset-0 z-30 rounded-xl border-2 border-dashed border-accent bg-background/80 flex items-center justify-center pointer-events-none">
                    <div className="flex flex-col items-center gap-2 text-accent">
                        <UploadIcon className="size-10" />
                        <span className="font-medium">Drop to upload into /{currentPath}</span>
                    </div>
                </div>
            )}

            <FolderPickerDialog
                open={!!picker}
                title={picker?.action === 'copy' ? 'Copy to...' : 'Move to...'}
                actionLabel={picker?.action === 'copy' ? 'Copy' : 'Move'}
                startPath={currentPath}
                onPick={pickDone}
                onClose={() => setPicker(null)}
            />
        </div>
    );
}
