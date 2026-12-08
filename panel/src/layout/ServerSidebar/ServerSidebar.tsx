import { cn } from '@/lib/utils';
import { handleExternalLinkClick } from "@/lib/navigation";
import ServerMenu from './ServerMenu';
import ServerSwitcher from './ServerSwitcher';
import ServerControls from './ServerControls';
import ServerStatus from './ServerStatus';
import ServerSchedule from './ServerSchedule';


type ServerSidebarProps = {
    isSheet?: boolean;
    /** false: this admin has no server open (none they can access) */
    hasServer?: boolean;
};
export function ServerSidebar({ isSheet, hasServer = true }: ServerSidebarProps) {
    return (
        <aside
            className={cn(
                'flex flex-col gap-4 z-10',
                isSheet ? 'px-4 py-6' : 'tx-sidebar hidden lg:flex',
            )}
        >
            <div className={cn(
                !isSheet && 'rounded-xl border bg-card text-card-foreground shadow-sm p-4',
                'flex flex-col gap-3',
            )}>
                <ServerSwitcher />
                {hasServer && <ServerMenu />}
            </div>
            <hr className={isSheet ? 'block' : 'hidden'} />
            {hasServer && <div className={cn(
                !isSheet && 'rounded-xl border bg-card text-card-foreground shadow-sm p-4',
                'flex flex-col gap-4'
            )}>
                {/* <h2 className="text-lg font-semibold tracking-tight overflow-hidden text-ellipsis">
                    Controls & Status
                </h2> */}
                <ServerControls />
                <ServerStatus />
                <ServerSchedule />
            </div>}
            <hr className={isSheet ? 'block' : 'hidden'} />


            {window.txConsts.isWebInterface ? (
                <div className='flex flex-col items-center justify-center gap-1 text-sm font-light opacity-85 hover:opacity-100'>
                    <span className={cn(
                        'text-muted-foreground',
                        window.txConsts.txaVersion.includes('-') && 'text-destructive-inline font-semibold',
                    )}>
                        gmAdmin <strong>v{window.txConsts.txaVersion}</strong>
                        {window.txConsts.buildCommit && <span className="opacity-70"> ({window.txConsts.buildCommit})</span>}
                    </span>
                </div>
            ) : null}
        </aside>
    );
}
