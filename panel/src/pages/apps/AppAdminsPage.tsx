import ServerAdminsPage from '@/pages/server/ServerAdminsPage';
import { useAppId } from './appsApi';

/** The people who can manage this app, and what each may do (the same page as servers have) */
export default function AppAdminsPage() {
    const id = useAppId();
    return <ServerAdminsPage key={id} api={`/gmadmin/apps/${id}/admins`} what="app" />;
}
