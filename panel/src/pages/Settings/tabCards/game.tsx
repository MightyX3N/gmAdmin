import { useEffect, useMemo, useState } from "react";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import SwitchText from "@/components/SwitchText";
import InlineCode from "@/components/InlineCode";
import { SettingItem, SettingItemDesc } from "../settingsItems";
import SettingsCardShell from "../SettingsCardShell";
import type { SettingsCardProps } from "../utils";
import { useGmGet, useGmPost } from "@/pages/gmadmin/api";
import { txToast } from "@/components/TxToaster";
import { useAdminPerms } from "@/hooks/auth";

type GameSettingDef = {
    key: string;
    label: string;
    type: 'string' | 'number' | 'boolean' | 'secret';
    default: string | number | boolean;
    description?: string;
    placeholder?: string;
    min?: number;
    max?: number;
    requiresRestart?: boolean;
};

type GameResp = {
    current: string;
    adapters: { id: string, name: string, description?: string, pluginId?: string }[];
    settings: GameSettingDef[];
    values: Record<string, string | number | boolean>;
};

/**
 * Settings of the current game (Garry's Mod: port, map, gamemode, Workshop collection...).
 * The fields come from the game adapter, so plugin games get their own fields here too.
 */
export default function ConfigCardGame({ cardCtx, pageCtx }: SettingsCardProps) {
    const { hasPerm } = useAdminPerms();
    const isReadOnly = !hasPerm('settings.write');
    const gameSwr = useGmGet<GameResp>('/gmadmin/game');
    const post = useGmPost();
    const [game, setGame] = useState<string>('');
    const [values, setValues] = useState<Record<string, any>>({});
    const [isSaving, setIsSaving] = useState(false);

    //Load from the API
    useEffect(() => {
        if (!gameSwr.data) return;
        setGame(gameSwr.data.current);
        setValues({ ...gameSwr.data.values });
    }, [gameSwr.data]);

    const isDirty = useMemo(() => {
        if (!gameSwr.data) return false;
        if (game !== gameSwr.data.current) return true;
        return Object.keys(values).some((k) => String(values[k]) !== String(gameSwr.data!.values[k]));
    }, [values, game, gameSwr.data]);

    useEffect(() => {
        if (isDirty) {
            pageCtx.setCardPendingSave(cardCtx);
        } else if (pageCtx.cardPendingSave?.cardId === cardCtx.cardId) {
            pageCtx.setCardPendingSave(null);
        }
    }, [isDirty]);

    const handleSave = async () => {
        setIsSaving(true);
        const resp = await post<{ success: boolean, restartNeeded: boolean }>('/gmadmin/game', { game, values });
        setIsSaving(false);
        if (!resp) return;
        txToast.success({
            title: 'Game Settings Saved!',
            msg: resp.restartNeeded ? 'Restart the server for the changes to take effect.' : 'They will be used the next time the server starts.',
        });
        pageCtx.setCardPendingSave(null);
        gameSwr.mutate();
    };

    const setValue = (key: string, value: any) => setValues((prev) => ({ ...prev, [key]: value }));
    const data = gameSwr.data;

    return (
        <SettingsCardShell
            cardCtx={cardCtx}
            pageCtx={{ ...pageCtx, isLoading: gameSwr.isLoading, isSaving, swrError: gameSwr.error?.message, isReadOnly }}
            onClickSave={handleSave}
        >
            {data && data.adapters.length > 1 && (
                <SettingItem label="Game">
                    <Select value={game} onValueChange={setGame} disabled={isReadOnly}>
                        <SelectTrigger>
                            <SelectValue placeholder="Select a game" />
                        </SelectTrigger>
                        <SelectContent>
                            {data.adapters.map((a) => (
                                <SelectItem key={a.id} value={a.id}>
                                    {a.name}{a.pluginId ? ` (plugin: ${a.pluginId})` : ''}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                    <SettingItemDesc>
                        Games other than Garry's Mod come from plugins. Save, then reload this page to see the settings of the new game.
                    </SettingItemDesc>
                </SettingItem>
            )}
            {data?.settings.map((def) => {
                const id = `game-${def.key}`;
                const value = values[def.key];
                return (
                    <SettingItem key={def.key} label={def.label} htmlFor={id} showOptional={def.type === 'secret' || def.default === ''}>
                        {def.type === 'boolean' ? (
                            <SwitchText
                                id={id}
                                checkedLabel="Enabled"
                                uncheckedLabel="Disabled"
                                checked={value === true}
                                onCheckedChange={(v) => setValue(def.key, v)}
                                disabled={isReadOnly}
                            />
                        ) : (
                            <Input
                                id={id}
                                type={def.type === 'number' ? 'number' : def.type === 'secret' ? 'password' : 'text'}
                                autoComplete="off"
                                value={value === undefined ? '' : String(value)}
                                min={def.min}
                                max={def.max}
                                placeholder={def.placeholder ?? (def.default !== '' ? String(def.default) : undefined)}
                                onChange={(e) => setValue(def.key, def.type === 'number' ? (e.target.value === '' ? '' : Number(e.target.value)) : e.target.value)}
                                disabled={isReadOnly}
                            />
                        )}
                        {(def.description || def.requiresRestart) && (
                            <SettingItemDesc>
                                {def.description}
                                {def.requiresRestart && <> {def.description ? <br /> : null}<span className="opacity-75">Takes effect after a server restart.</span></>}
                            </SettingItemDesc>
                        )}
                    </SettingItem>
                );
            })}
            {data?.current === 'gmod' && (
                <SettingItemDesc>
                    Individual Workshop addons are managed on the <InlineCode>Workshop</InlineCode> page.
                    The collection above uses Garry's Mod's own download system instead.
                </SettingItemDesc>
            )}
        </SettingsCardShell>
    );
}
