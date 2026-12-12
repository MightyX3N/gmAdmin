import { useState } from 'react';

/** Colours for tiles without a picture: picked from the game's name, so a game always gets the same one */
const TILE_COLOURS = ['#1e40af', '#166534', '#9a3412', '#991b1b', '#6d28d9', '#1d4ed8', '#3f6212', '#334155', '#0f766e', '#a16207', '#86198f', '#155e75'];
const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7);

/** The first letters of a name: "Garry's Mod" → GM, "Minecraft: Paper" → MP, "Jellyfin" → JE */
export const initialsOf = (name: string) => {
    const words = name.replace(/\(app\)/i, '').split(/[^A-Za-z0-9]+/).filter(Boolean);
    if (!words.length) return '?';
    if (words.length === 1) return words[0].slice(0, 2).toUpperCase();
    return (words[0][0] + words[1][0]).toUpperCase();
};

/**
 * A game's or app's icon: its picture (Library entry, its own, or the store's), else its first letters on a
 * coloured tile
 */
export function GameTile({ name, icon, size = 40 }: { name: string, icon?: string | null, size?: number }) {
    const [broken, setBroken] = useState(false);
    const style = { width: size, height: size, borderRadius: Math.round(size / 4) };
    if (icon && !broken) {
        return <img src={icon} alt="" aria-hidden onError={() => setBroken(true)} className="shrink-0 object-cover bg-secondary" style={style} />;
    }
    return (
        <span aria-hidden className="shrink-0 inline-flex items-center justify-center font-bold text-white"
            style={{ ...style, background: TILE_COLOURS[hash(name) % TILE_COLOURS.length], fontSize: Math.max(11, Math.round(size / 3)) }}>
            {initialsOf(name)}
        </span>
    );
}
