import { PageHeading } from '@/components/gm/bits';
import AdminsPage from '@/pages/gmadmin/AdminsPage';
import HostingPage from '@/pages/hosting/HostingPage';

/**
 * Host area > Accounts & hosting: who can log in, and how accounts get their own servers
 */
export default function HostAccountsPage() {
    return <>
        <PageHeading title="Accounts & hosting" sub="Accounts and their pools." />
        <AdminsPage embedded />
        <HostingPage embedded />
    </>;
}
