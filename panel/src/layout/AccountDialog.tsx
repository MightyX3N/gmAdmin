import InlineCode from "@/components/InlineCode";
import { Button } from "@/components/ui/button";
import {
    Dialog,
    DialogContent, DialogHeader,
    DialogTitle
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useAuth } from "@/hooks/auth";
import { useEffect, useState } from "react";
import { TabsTrigger, TabsList, TabsContent, Tabs } from "@/components/ui/tabs";
import { ApiChangeIdentifiersReq, ApiChangePasswordReq } from "@shared/authApiTypes";
import { useAccountModal, useCloseAccountModal } from "@/hooks/dialogs";
import { GenericApiOkResp } from "@shared/genericApiTypes";
import { fetchWithTimeout, useAuthedFetcher, useBackendApi } from "@/hooks/fetch";
import consts from "@shared/consts";
import { txToast } from "@/components/TxToaster";
import useSWR from 'swr';
import TxAnchor from "@/components/TxAnchor";
import { act, api, useApi } from "@/pages/hosting/api";
import Avatar from "@/components/Avatar";


/**
 * Change Password tab
 */
function ChangePasswordTab() {
    const { authData, setAuthData } = useAuth();
    const { setAccountModalTab } = useAccountModal();
    const closeAccountModal = useCloseAccountModal();
    const changePasswordApi = useBackendApi<GenericApiOkResp, ApiChangePasswordReq>({
        method: 'POST',
        path: '/auth/changePassword'
    });

    const [oldPassword, setOldPassword] = useState('');
    const [newPassword, setNewPassword] = useState('');
    const [newPasswordConfirm, setNewPasswordConfirm] = useState('');
    const [error, setError] = useState('');
    const [isSaving, setIsSaving] = useState(false);

    const handleSubmit = (event?: React.FormEvent<HTMLFormElement>) => {
        event?.preventDefault();
        if (!authData) return;
        setError('');

        if (newPassword.length < consts.adminPasswordMinLength || newPassword.length > consts.adminPasswordMaxLength) {
            setError(`The password must be between ${consts.adminPasswordMinLength} and ${consts.adminPasswordMaxLength} digits long.`);
            return;
        } else if (newPassword !== newPasswordConfirm) {
            setError('The passwords do not match.');
            return;
        }

        setIsSaving(true);
        changePasswordApi({
            data: {
                newPassword,
                oldPassword: authData.isTempPassword ? undefined : oldPassword,
            },
            error: (error) => {
                setIsSaving(false);
                setError(error);
            },
            success: (data) => {
                setIsSaving(false);
                if ('success' in data) {
                    if (authData.isTempPassword) {
                        setAccountModalTab('identifiers');
                        setAuthData({
                            ...authData,
                            isTempPassword: false,
                        });
                    } else {
                        txToast.success('Password changed successfully!');
                        closeAccountModal();
                    }
                } else {
                    setError(data.error)
                }
            }
        });
    };

    if (!authData) return;
    return (
        <TabsContent value="password" tabIndex={undefined}>
            <form onSubmit={handleSubmit}>
                {authData.isTempPassword ? (<p className="text-sm text-warning-inline">
                    Your account has a temporary password that needs to be changed before you can use this web panel. <br />
                    <strong>Make sure to take note of your new password before saving.</strong>
                </p>) : (<p className="text-sm text-muted-foreground">
                    You can use your password to login to the gmAdmin interface without using the Steam login button.
                </p>)}
                <div className="space-y-3 pt-2 pb-6">
                    {!authData.isTempPassword && (
                        <div className="space-y-1">
                            <Label htmlFor="current-password">Current Password</Label>
                            <Input
                                id="current-password"
                                placeholder="Enter current password"
                                type="password"
                                value={oldPassword}
                                autoFocus
                                required
                                onChange={(e) => {
                                    setOldPassword(e.target.value);
                                    setError('');
                                }}
                            />
                        </div>
                    )}
                    <div className="space-y-1">
                        <Label htmlFor="new-password">New Password</Label>
                        <Input
                            id="new-password"
                            autoComplete="new-password"
                            placeholder="Enter new password"
                            type="password"
                            value={newPassword}
                            autoFocus={authData.isTempPassword}
                            required
                            onChange={(e) => {
                                setNewPassword(e.target.value);
                                setError('');
                            }}
                        />
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="confirm-password">Confirm Password</Label>
                        <Input
                            id="confirm-password"
                            autoComplete="new-password"
                            placeholder="Repeat new password"
                            type="password"
                            required
                            onChange={(e) => {
                                setNewPasswordConfirm(e.target.value);
                                setError('');
                            }}
                        />
                    </div>
                </div>

                {error && <p className="text-destructive text-center -mt-2 mb-4">{error}</p>}
                <Button
                    className="w-full"
                    type="submit"
                    disabled={isSaving}
                >
                    {isSaving ? 'Saving...' : authData.isTempPassword ? 'Save & Next' : 'Change Password'}
                </Button>
            </form>
        </TabsContent>
    );
}


/**
 * Change Identifiers tab
 */
/** Link Discord by logging in to it (when the host set up a Discord application): no ID to look up */
function DiscordLinkButton() {
    const [can, setCan] = useState(false);
    const [busy, setBusy] = useState(false);
    useEffect(() => {
        fetch('/auth/setup').then((r) => r.json()).then((d) => setCan(!!d?.discordLink)).catch(() => { });
    }, []);
    if (!can) return null;
    const link = async () => {
        setBusy(true);
        try {
            const r = await fetch(`/auth/discord/redirect?origin=${encodeURIComponent(window.location.origin)}&link=1`).then((x) => x.json());
            if (r.authUrl) window.location.href = r.authUrl;
            else { txToast.error(r.error ?? 'Could not start linking Discord.'); setBusy(false); }
        } catch (e) {
            txToast.error((e as Error).message);
            setBusy(false);
        }
    };
    return <Button type="button" variant="outline" size="sm" disabled={busy} onClick={link}>Link with Discord</Button>;
}

function ChangeIdentifiersTab() {
    const authedFetcher = useAuthedFetcher();
    const [cfxreId, setCfxreId] = useState('');
    const [discordId, setDiscordId] = useState('');
    const [error, setError] = useState('');
    const [isConvertingFivemId, setIsConvertingFivemId] = useState(false);
    const closeAccountModal = useCloseAccountModal();
    const [isSaving, setIsSaving] = useState(false);

    const currIdsResp = useSWR<ApiChangeIdentifiersReq>(
        '/auth/getIdentifiers',
        () => authedFetcher<ApiChangeIdentifiersReq>('/auth/getIdentifiers'),
        {
            //the data min interval is 5 mins, so we can safely cache for 1 min
            revalidateOnMount: true,
            revalidateOnFocus: false,
        }
    );

    useEffect(() => {
        if (!currIdsResp.data) return;
        setCfxreId(currIdsResp.data.cfxreId);
        setDiscordId(currIdsResp.data.discordId);
    }, [currIdsResp.data]);

    useEffect(() => {
        setError(currIdsResp.error?.message ?? '');
    }, [currIdsResp.error]);

    const changeIdentifiersApi = useBackendApi<GenericApiOkResp, ApiChangeIdentifiersReq>({
        method: 'POST',
        path: '/auth/changeIdentifiers'
    });

    const handleSubmit = (event?: React.FormEvent<HTMLFormElement>) => {
        event?.preventDefault();
        setError('');
        setIsSaving(true);
        changeIdentifiersApi({
            data: { cfxreId, discordId },
            error: (error) => {
                setError(error);
            },
            success: (data) => {
                setIsSaving(false);
                if ('success' in data) {
                    txToast.success('Identifiers changed successfully!');
                    closeAccountModal();
                } else {
                    setError(data.error)
                }
            }
        });
    };

    const handleCfxreIdBlur = async () => {
        if (!cfxreId) return;
        const trimmed = cfxreId.trim();
        //SteamID64 typed without the prefix (other formats and profile links are converted by the server)
        if (/^7656119\d{10}$/.test(trimmed)) {
            setCfxreId(`steam:${trimmed}`);
        } else if (cfxreId !== trimmed) {
            setCfxreId(trimmed);
        }
    }

    const handleDiscordIdBlur = () => {
        if (!discordId) return;
        const trimmed = discordId.trim();
        if (/^\d+$/.test(trimmed)) {
            setDiscordId(`discord:${trimmed}`);
        } else if (discordId !== trimmed) {
            setDiscordId(trimmed);
        }
    }

    return (
        <TabsContent value="identifiers" tabIndex={undefined}>
            <form onSubmit={handleSubmit}>
                <p className="text-sm text-muted-foreground">
                    The identifiers are optional for accessing the <strong>Web Panel</strong> but required for you to be able to use the <strong>In Game Menu</strong> and the <strong>Discord Bot</strong>. <br />
                    <strong>It is recommended that you configure at least one.</strong>
                </p>
                <div className="space-y-3 pt-2 pb-6">
                    <div className="space-y-1">
                        <Label htmlFor="cfxreId">Steam account <span className="text-sm opacity-75 text-info">(optional)</span></Label>
                        <Input
                            id="cfxreId"
                            autoCapitalize="none"
                            autoComplete="off"
                            autoCorrect="off"
                            placeholder="steam:76561198000000000"
                            value={currIdsResp.isLoading || isConvertingFivemId ? 'loading...' : cfxreId}
                            disabled={currIdsResp.isLoading || isConvertingFivemId}
                            autoFocus
                            onBlur={handleCfxreIdBlur}
                            onChange={(e) => {
                                setCfxreId(e.target.value);
                                setError('');
                            }}
                        />
                        <p className="text-sm text-muted-foreground">
                            Your SteamID64, <InlineCode>STEAM_0:X:Y</InlineCode> or your <TxAnchor href="https://steamcommunity.com/my/profile">Steam profile</TxAnchor> link, it is converted automatically. <br />
                            This is required for the in-game admin menu and to login with the Steam button.
                        </p>
                    </div>
                    <div className="space-y-1">
                        <Label htmlFor="discordId">Discord identifier <span className="text-sm opacity-75 text-info">(optional)</span></Label>
                        <Input
                            id="discordId"
                            autoCapitalize="none"
                            autoComplete="off"
                            autoCorrect="off"
                            placeholder="discord:000000000000000000"
                            value={currIdsResp.isLoading ? 'loading...' : discordId}
                            disabled={currIdsResp.isLoading}
                            onBlur={handleDiscordIdBlur}
                            onChange={(e) => {
                                setDiscordId(e.target.value);
                                setError('');
                            }}
                        />
                        <p className="text-sm text-muted-foreground">
                            You can get your Discord User ID by following <TxAnchor href="https://support.discordapp.com/hc/en-us/articles/206346498-Where-can-I-find-my-User-Server-Message-ID">this guide</TxAnchor>. <br />
                            This is required if you want to use the Discord Bot slash commands.
                        </p>
                        <DiscordLinkButton />
                    </div>
                </div>

                {error && <p className="text-destructive text-center -mt-2 mb-4">{error}</p>}
                <Button
                    className="w-full"
                    type="submit"
                    disabled={!currIdsResp || isSaving}
                >
                    {isSaving ? 'Saving...' : 'Save Changes'}
                </Button>
            </form>
        </TabsContent>
    );
}


/**
 * Email tab (hosting): payments find the account by it, and free servers can need it checked
 */
function EmailTab() {
    const swr = useApi<{ hosting: boolean, email?: string | null, emailChecked?: boolean, emailReady?: boolean }>('/gmadmin/account');
    const [email, setEmail] = useState('');
    const [busy, setBusy] = useState(false);
    useEffect(() => { if (swr.data) setEmail(swr.data.email ?? ''); }, [swr.data?.email]);
    const d = swr.data;
    const save = async (e: React.FormEvent) => {
        e.preventDefault();
        setBusy(true);
        const out = await act<{ sent: boolean }>('POST', '/gmadmin/account/email', { email });
        setBusy(false);
        if (out) {
            txToast.success(out.sent ? 'Saved. Check your inbox for the link.' : 'Saved.');
            swr.mutate();
        }
    };
    const resend = async () => { if (await act('POST', '/gmadmin/account/email/check', {}, 'Sent. Check your inbox.')) swr.mutate(); };
    return (
        <TabsContent value="email" tabIndex={undefined}>
            <form onSubmit={save} className="grid gap-4">
                <div className="grid gap-2">
                    <Label htmlFor="acc-email">Email</Label>
                    <Input id="acc-email" type="email" autoComplete="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@example.com" />
                    <p className="text-sm text-muted-foreground m-0">
                        Payments (like Ko-fi) find your account by this email.
                        {d?.email ? (d.emailChecked ? ' It\'s checked.' : d.emailReady ? ' It isn\'t checked yet: open the link we sent.' : '') : ''}
                    </p>
                    {d?.email && !d.emailChecked && d.emailReady && <div><Button type="button" variant="outline" size="sm" onClick={resend}>Send the link again</Button></div>}
                </div>
                <Button className="w-full" type="submit" disabled={busy || !d || email === (d.email ?? '')}>{busy ? 'Saving...' : 'Save'}</Button>
            </form>
        </TabsContent>
    );
}

/**
 * Account Dialog
 */
export default function AccountDialog() {
    const { authData } = useAuth();
    const {
        isAccountModalOpen, setAccountModalOpen,
        accountModalTab, setAccountModalTab
    } = useAccountModal();
    const hosting = !!useApi<{ hosting: boolean }>(authData ? '/gmadmin/account' : null).data?.hosting;

    useEffect(() => {
        if (!authData) return;
        if (authData.isTempPassword) {
            setAccountModalOpen(true);
            setAccountModalTab('password');
        }
    }, []);

    const dialogSetIsClose = (newState: boolean) => {
        if (!newState && authData && !authData.isTempPassword) {
            setAccountModalOpen(false);
            setTimeout(() => {
                setAccountModalTab('password');
            }, 500);
        }
    }

    if (!authData) return;
    return (
        <Dialog
            open={isAccountModalOpen}
            onOpenChange={dialogSetIsClose}
        >
            <DialogContent className="sm:max-w-lg" tabIndex={undefined}>
                <DialogHeader>
                    <DialogTitle className="text-2xl font-bold">
                        {authData.isTempPassword ? 'Welcome to gmAdmin!' : `Your Account - ${authData.name}`}
                    </DialogTitle>
                </DialogHeader>
                {!authData.isTempPassword && <SteamBlock name={authData.name} />}
                <Tabs
                    defaultValue="password"
                    value={accountModalTab}
                    onValueChange={setAccountModalTab}
                >
                    <TabsList className={`grid w-full mb-4 ${hosting ? 'grid-cols-3' : 'grid-cols-2'}`}>
                        <TabsTrigger value="password">Password</TabsTrigger>
                        <TabsTrigger value="identifiers" disabled={authData.isTempPassword}>Identifiers</TabsTrigger>
                        {hosting && <TabsTrigger value="email" disabled={authData.isTempPassword}>Email</TabsTrigger>}
                    </TabsList>
                    <ChangePasswordTab />
                    <ChangeIdentifiersTab />
                    {hosting && <EmailTab />}
                </Tabs>
            </DialogContent>
        </Dialog>
    );
}


/** Your account: the Steam account it's linked to (its picture, logging in with Steam), or Link Steam */
function SteamBlock({ name }: { name: string }) {
    const swr = useApi<{ linked: string | null, picture: string | null, name: string | null }>('/auth/steam');
    const [busy, setBusy] = useState(false);
    const link = async () => {
        setBusy(true);
        try {
            const out = await api<{ authUrl: string }>('POST', '/auth/steam/link', { origin: window.location.origin });
            window.location.href = out.authUrl;
        } catch (error) {
            txToast.error({ title: 'Error', msg: (error as Error).message });
            setBusy(false);
        }
    };
    const unlink = async () => {
        if (await act('POST', '/auth/steam/unlink', {}, 'Steam is unlinked.')) swr.mutate();
    };
    const linked = swr.data?.linked;
    return (
        <div className="flex flex-col gap-4 mb-2">
            <div className="flex gap-3.5 items-center">
                {swr.data?.picture
                    ? <img src={swr.data.picture} alt="" className="size-16 rounded-xl object-cover" />
                    : <Avatar className="size-16 rounded-xl text-3xl" username={name} />}
                <div className="min-w-0">
                    <b>{name}</b>
                    <div className="text-sm text-muted-foreground">{swr.data?.picture ? 'Your picture comes from Steam.' : linked ? 'Your Steam picture shows here soon.' : 'Link Steam to use your Steam picture.'}</div>
                </div>
            </div>
            <div className="flex flex-col gap-2">
                <b className="text-sm">Steam</b>
                {linked ? (
                    <div className="flex gap-2 items-center flex-wrap text-sm">
                        <span className="flex-1 min-w-[200px]">Linked: {swr.data?.name ? <><b>{swr.data.name}</b> ({linked})</> : <b>{linked}</b>}. You can log in with Steam.</span>
                        <Button variant="outline" onClick={unlink}>Unlink</Button>
                    </div>
                ) : (
                    <div className="flex flex-col gap-2">
                        <div><Button onClick={link} disabled={busy || !swr.data}>Link Steam</Button></div>
                        <p className="m-0 text-xs text-muted-foreground">Link Steam signs you in through Steam once. Then you can log in with it, your picture comes from Steam, and in-game admin works with your Steam ID.</p>
                    </div>
                )}
            </div>
        </div>
    );
}
