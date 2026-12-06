import { useAuthedFetcher } from "@/hooks/fetch";
import { txToast } from "@/components/TxToaster";
import useSWR from "swr";

/**
 * GET helper for the gmAdmin pages, with optional polling
 */
export function useGmGet<T>(path: string | null, refreshInterval = 0) {
    const fetcher = useAuthedFetcher();
    return useSWR<T>(path, async (url: string) => {
        const data = await fetcher<any>(url);
        if (data?.error) throw new Error(data.error);
        return data as T;
    }, {
        refreshInterval,
        revalidateOnFocus: true,
    });
}

/**
 * POST helper that shows a toast for errors (and optionally for success)
 */
export function useGmPost() {
    const fetcher = useAuthedFetcher();
    return async <T = any>(path: string, body: any, successMsg?: string): Promise<T | null> => {
        try {
            const data = await fetcher<any>(path, { method: 'POST', body });
            if (data?.error) {
                txToast.error({ title: 'Error', msg: data.error });
                return null;
            }
            if (data?.type === 'error') {
                txToast.error({ title: data.title ?? 'Error', msg: data.msg ?? 'Unknown error' });
                return null;
            }
            if (successMsg) txToast.success(successMsg);
            return data as T;
        } catch (error) {
            txToast.error({ title: 'Request failed', msg: (error as Error).message });
            return null;
        }
    };
}

export const formatBytes = (bytes?: number) => {
    if (bytes === undefined || bytes === null || !Number.isFinite(bytes)) return '';
    const units = ['B', 'KB', 'MB', 'GB'];
    let val = bytes;
    let i = 0;
    while (val >= 1024 && i < units.length - 1) {
        val /= 1024;
        i++;
    }
    return `${val.toFixed(i === 0 ? 0 : 1)} ${units[i]}`;
};
