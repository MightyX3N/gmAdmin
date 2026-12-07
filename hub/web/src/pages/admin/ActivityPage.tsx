import { ActivityIcon, Loader2Icon } from "lucide-react";
import { Card } from "@/components/ui/card";
import { useApi } from "../../api";
import { PageTitle } from "../../components/Layout";

type Entry = { id: number, event: string, details: string, ip: string | null, createdAt: number, username: string | null, serverName: string | null };

export default function ActivityPage() {
    const swr = useApi<Entry[]>('/api/admin/activity', { refreshInterval: 10000 });
    return (
        <div className="max-w-5xl">
            <PageTitle title="Activity" icon={<ActivityIcon />} />
            <Card className="overflow-x-auto">
                {swr.isLoading ? <div className="flex justify-center py-10"><Loader2Icon className="size-5 animate-spin" /></div> : (
                    <table className="w-full text-sm">
                        <thead className="text-left text-xs text-muted-foreground border-b">
                            <tr><th className="p-3">When</th><th className="p-3">Who</th><th className="p-3">What</th><th className="p-3 hidden md:table-cell">Server</th><th className="p-3 hidden lg:table-cell">IP</th></tr>
                        </thead>
                        <tbody>
                            {(swr.data ?? []).map((e) => (
                                <tr key={e.id} className="border-b last:border-b-0">
                                    <td className="p-3 whitespace-nowrap text-muted-foreground">{new Date(e.createdAt).toLocaleString()}</td>
                                    <td className="p-3">{e.username ?? <span className="text-muted-foreground">system</span>}</td>
                                    <td className="p-3"><span className="font-mono text-xs">{e.event}</span>{e.details ? <span className="text-muted-foreground"> {e.details}</span> : null}</td>
                                    <td className="p-3 hidden md:table-cell">{e.serverName ?? ''}</td>
                                    <td className="p-3 hidden lg:table-cell font-mono text-xs text-muted-foreground">{e.ip ?? ''}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                )}
            </Card>
        </div>
    );
}
