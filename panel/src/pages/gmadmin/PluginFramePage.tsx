import { useEffect, useRef } from "react";
import { useRoute } from "wouter";
import { useGmGet } from "./api";
import type { PluginsResp } from "./PluginsPage";
import { useSetPageTitle } from "@/hooks/pages";
import { hotkeyEventListener } from "@/lib/hotkeyEventListener";
import { Loader2Icon } from "lucide-react";

/**
 * A page added by a plugin, shown in an iframe like txAdmin's legacy pages
 */
export default function PluginFramePage() {
    const [, params] = useRoute<{ pluginId: string, pageId: string }>('/plugin/:pluginId/:pageId');
    const pluginsSwr = useGmGet<PluginsResp>('/gmadmin/plugins');
    const setPageTitle = useSetPageTitle();
    const iframeRef = useRef<HTMLIFrameElement>(null);

    const plugin = pluginsSwr.data?.installed.find((p) => p.id === params?.pluginId);
    const page = plugin?.pages.find((p) => p.id === params?.pageId);

    useEffect(() => {
        if (page) setPageTitle(page.title);
    }, [page?.title]);

    useEffect(() => {
        iframeRef.current?.contentWindow?.addEventListener('keydown', hotkeyEventListener);
    }, [page]);

    if (pluginsSwr.isLoading) {
        return <div className="flex items-center justify-center w-full p-10 text-muted-foreground">
            <Loader2Icon className="size-6 animate-spin mr-2" /> Loading...
        </div>;
    }
    if (!plugin || !page || !plugin.loaded) {
        return <div className="w-full p-10 text-center text-muted-foreground">
            This plugin page is not available (plugin missing, disabled or failed to load).
        </div>;
    }
    return (
        <iframe
            ref={iframeRef}
            id="legacyPageIframe"
            src={`/plugins/${plugin.id}/page/${page.path.replace(/^\/+/, '')}`}
            title={page.title}
            //the whole height under the top bar
            className="w-full h-[var(--content-vh)] min-h-[480px] rounded-xl"
        ></iframe>
    );
}
