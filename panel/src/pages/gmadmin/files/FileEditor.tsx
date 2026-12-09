import { useEffect, useMemo, useRef, useState } from "react";
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror";
import { StreamLanguage } from "@codemirror/language";
import { ArrowLeftIcon, DownloadIcon, FileWarningIcon, Loader2Icon, SaveIcon } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useAuthedFetcher } from "@/hooks/fetch";
import { useTheme } from "@/hooks/theme";
import { useOpenConfirmDialog } from "@/hooks/dialogs";
import { txToast } from "@/components/TxToaster";
import { formatBytes } from "../api";
import { baseName, downloadUrl, parentPath, useFilesTarget, useUploader, withQuery } from "./filesApi";

type ReadResp = {
    content?: string;
    binary?: boolean;
    tooBig?: boolean;
    size: number;
    mtime: number;
    error?: string;
};

//Syntax highlighting by file extension, each language loaded only when needed
const legacy = (load: () => Promise<any>) => async () => [StreamLanguage.define(await load())];
const languageLoaders: [string[], () => Promise<Extension[]>][] = [
    [['.lua'], legacy(async () => (await import('@codemirror/legacy-modes/mode/lua')).lua)],
    [['.json', '.vdf'], async () => [(await import('@codemirror/lang-json')).json()]],
    [['.js', '.mjs', '.cjs'], async () => [(await import('@codemirror/lang-javascript')).javascript()]],
    [['.ts', '.tsx', '.jsx'], async () => [(await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true })]],
    [['.yml', '.yaml'], async () => [(await import('@codemirror/lang-yaml')).yaml()]],
    [['.xml', '.svg'], async () => [(await import('@codemirror/lang-xml')).xml()]],
    [['.html', '.htm', '.ejs'], async () => [(await import('@codemirror/lang-html')).html()]],
    [['.css'], async () => [(await import('@codemirror/lang-css')).css()]],
    [['.md'], async () => [(await import('@codemirror/lang-markdown')).markdown()]],
    [['.py'], async () => [(await import('@codemirror/lang-python')).python()]],
    [['.sql'], async () => [(await import('@codemirror/lang-sql')).sql()]],
    [['.sh', '.bash', '.env'], legacy(async () => (await import('@codemirror/legacy-modes/mode/shell')).shell)],
    [['.ini', '.properties', '.conf'], legacy(async () => (await import('@codemirror/legacy-modes/mode/properties')).properties)],
    [['.toml'], legacy(async () => (await import('@codemirror/legacy-modes/mode/toml')).toml)],
];

/**
 * Text editor for one file, filling the page
 */
export default function FileEditor({ filePath, canWrite, onClose }: {
    filePath: string,
    canWrite: boolean,
    onClose: () => void,
}) {
    const fetcher = useAuthedFetcher();
    const upload = useUploader();
    const target = useFilesTarget();
    const { theme } = useTheme();
    const openConfirmDialog = useOpenConfirmDialog();
    const [file, setFile] = useState<ReadResp | null>(null);
    const [loadError, setLoadError] = useState<string | null>(null);
    const [content, setContent] = useState('');
    const [saved, setSaved] = useState('');
    const [saving, setSaving] = useState(false);
    const [langExt, setLangExt] = useState<Extension[]>([]);
    const dirty = content !== saved;
    const name = baseName(filePath);
    const isDark = useMemo(() => document.documentElement.classList.contains('dark'), [theme]);

    //Load the file
    useEffect(() => {
        let cancelled = false;
        setFile(null);
        setLoadError(null);
        fetcher<ReadResp>(`${target.api}/read?${withQuery(target, `path=${encodeURIComponent(filePath)}`)}`).then((resp) => {
            if (cancelled) return;
            if (resp.error) return setLoadError(resp.error);
            setFile(resp);
            setContent(resp.content ?? '');
            setSaved(resp.content ?? '');
        }).catch((error) => !cancelled && setLoadError(error.message));
        return () => { cancelled = true };
    }, [filePath]);

    //Syntax highlighting from the file name
    useEffect(() => {
        const lower = name.toLowerCase();
        const match = languageLoaders.find(([exts]) => exts.some((ext) => lower.endsWith(ext)));
        if (!match) return setLangExt([]);
        let cancelled = false;
        match[1]().then((ext) => !cancelled && setLangExt(ext)).catch(() => !cancelled && setLangExt([]));
        return () => { cancelled = true };
    }, [name]);

    const save = async () => {
        if (!canWrite || saving) return;
        setSaving(true);
        try {
            await upload(new Blob([content], { type: 'text/plain' }), filePath, { edit: true });
            setSaved(content);
            txToast.success(`Saved ${name}`);
        } catch (error) {
            txToast.error({ title: 'Could not save', msg: (error as Error).message });
        } finally {
            setSaving(false);
        }
    };
    const saveRef = useRef(save);
    saveRef.current = save;

    //Ctrl+S / Cmd+S
    useEffect(() => {
        const handler = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
                e.preventDefault();
                saveRef.current();
            }
        };
        window.addEventListener('keydown', handler);
        return () => window.removeEventListener('keydown', handler);
    }, []);

    //Warn before leaving the page with unsaved changes
    useEffect(() => {
        if (!dirty) return;
        const handler = (e: BeforeUnloadEvent) => {
            e.preventDefault();
            e.returnValue = '';
        };
        window.addEventListener('beforeunload', handler);
        return () => window.removeEventListener('beforeunload', handler);
    }, [dirty]);

    const close = () => {
        if (!dirty) return onClose();
        openConfirmDialog({
            title: 'Unsaved changes',
            message: <>Close <strong>{name}</strong> without saving your changes?</>,
            actionLabel: 'Discard changes',
            confirmBtnVariant: 'destructive',
            onConfirm: onClose,
        });
    };

    const extensions = useMemo(() => [
        ...langExt,
        EditorView.lineWrapping,
        EditorView.theme({
            '&': { height: '100%', fontSize: '13px' },
            '.cm-scroller': { fontFamily: "'JetBrains Mono Variable', monospace" },
        }),
    ], [langExt]);

    return (
        <div className="flex flex-col h-[calc(var(--content-vh)-7rem)] min-h-[480px] w-full bg-card border md:rounded-xl overflow-hidden">
            <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b">
                <Button size="sm" variant="ghost" onClick={close}>
                    <ArrowLeftIcon className="size-4 mr-1" /> Back
                </Button>
                <div className="min-w-0 grow basis-40">
                    <div className="font-medium truncate">
                        {name}{dirty && <span className="text-warning-inline"> ●</span>}
                    </div>
                    <div className="text-xs text-muted-foreground font-mono truncate">/{parentPath(filePath)}</div>
                </div>
                <Button size="sm" variant="outline" asChild>
                    <a href={downloadUrl(target, [filePath])} download>
                        <DownloadIcon className="size-4 mr-1" /> Download
                    </a>
                </Button>
                {canWrite && file?.content !== undefined && (
                    <Button size="sm" onClick={save} disabled={!dirty || saving}>
                        {saving
                            ? <Loader2Icon className="size-4 mr-1 animate-spin" />
                            : <SaveIcon className="size-4 mr-1" />}
                        Save
                    </Button>
                )}
            </div>
            <div className="grow min-h-0">
                {loadError ? (
                    <div className="p-8 text-center text-destructive-inline">{loadError}</div>
                ) : !file ? (
                    <div className="flex items-center justify-center h-full text-muted-foreground">
                        <Loader2Icon className="size-6 animate-spin mr-2" /> Opening {name}...
                    </div>
                ) : file.content === undefined ? (
                    <div className="flex flex-col items-center justify-center gap-3 h-full p-8 text-center text-muted-foreground">
                        <FileWarningIcon className="size-10" />
                        <div>
                            {file.tooBig
                                ? <>This file is too big to edit here ({formatBytes(file.size)}).</>
                                : <>This doesn't look like a text file ({formatBytes(file.size)}).</>}
                            <br />You can download it instead.
                        </div>
                    </div>
                ) : (
                    <CodeMirror
                        value={content}
                        height="100%"
                        className="h-full"
                        theme={isDark ? 'dark' : 'light'}
                        extensions={extensions}
                        readOnly={!canWrite}
                        onChange={setContent}
                        basicSetup={{ tabSize: 4 }}
                    />
                )}
            </div>
        </div>
    );
}
