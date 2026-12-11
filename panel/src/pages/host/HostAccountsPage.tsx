import { PageHeading } from '@/components/gm/bits';
import AdminsPage from '@/pages/gmadmin/AdminsPage';
import HostingPage from '@/pages/hosting/HostingPage';
import TestRequests from './TestRequests';

/**
 * Host area > Accounts & hosting: who can log in, and how accounts get their own servers
 */
export default function HostAccountsPage() {
    return <>
        <PageHeading title="Accounts & hosting" sub="Accounts, their pools, and test pools." />
        <TestRequests />
        <AdminsPage embedded />
        <HostingPage embedded />
    </>;
}
