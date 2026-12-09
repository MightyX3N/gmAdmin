import { Route, Switch } from "wouter";
import Login from "../pages/auth/Login";
import Signup from "../pages/auth/Signup";
import DiscordCallback from '@/pages/auth/DiscordCallback';
import CfxreCallback from "../pages/auth/CfxreCallback";
import { Card } from "../components/ui/card";
import { useThemedImage } from "@/hooks/theme";
import { handleExternalLinkClick } from "@/lib/navigation";
import { AuthError } from "@/pages/auth/errors";

function AuthContentWrapper({ children }: { children: React.ReactNode }) {
    return (
        <div className="text-center">
            {children}
        </div>
    );
}


export default function AuthShell() {
    const customLogoUrl = useThemedImage(window.txConsts.providerLogo);
    return (
        <div className="min-h-screen flex items-center justify-center p-6 box-border">
            <div className="w-full max-w-[400px] flex flex-col gap-4">
                <Card className="p-7 flex flex-col gap-4">
                    {customLogoUrl ? (
                        <img className="max-w-44 max-h-14" src={customLogoUrl} alt={window.txConsts.providerName} />
                    ) : (
                        <div className="flex items-center gap-2.5 font-bold text-xl">
                            <span className="bg-blue-600 text-white rounded-[7px] px-[7px] py-[3px] text-base leading-tight">gm</span>Admin
                        </div>
                    )}
                    <Switch>
                        <Route path="/login"><Login /></Route>
                        <Route path="/signup"><Signup /></Route>
                        <Route path="/login/discord"><DiscordCallback /></Route>
                        <Route path="/login/callback"><AuthContentWrapper><CfxreCallback /></AuthContentWrapper></Route>
                        {/* the old first-start PIN pages: the owner account is made on /login now */}
                        <Route path="/addMaster/:rest*"><Login /></Route>
                        <Route path="/:fullPath*">
                            <AuthContentWrapper>
                                <AuthError error={{ errorTitle: '404 | Not Found', errorMessage: 'Something went wrong.' }} />
                            </AuthContentWrapper>
                        </Route>
                    </Switch>
                </Card>
                <div className="text-center text-muted-foreground text-xs">
                    gmAdmin <strong>v{window.txConsts.txaVersion}</strong>
                    &nbsp;·&nbsp;
                    <a href="https://github.com/MightyX3N/gmAdmin" target="_blank" rel="noopener noreferrer" className="hover:underline">GitHub</a>
                </div>
            </div>
        </div>
    );
}
