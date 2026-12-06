import { useId } from "react";

type LogoProps = {
    className?: string;
    style?: React.CSSProperties;
};

const FONT = `'Inter', 'Segoe UI', system-ui, -apple-system, sans-serif`;

/**
 * gmAdmin icon: rounded square with "gm"
 */
function IconShape({ x = 0, gradId }: { x?: number, gradId: string }) {
    return <g transform={`translate(${x} 0)`}>
        <rect width="288" height="288" rx="56" fill={`url(#${gradId})`} />
        <text
            x="144" y="196" textAnchor="middle"
            fontFamily={FONT} fontWeight="800" fontSize="168" letterSpacing="-10"
            fill="#fff"
        >gm</text>
    </g>;
}

function Gradient({ id }: { id: string }) {
    return <linearGradient id={id} x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stopColor="#4FB3FF" />
        <stop offset="1" stopColor="#1565C0" />
    </linearGradient>;
}

//Wordmark in the current text color
export function LogoFullSolidThin({ style, className }: LogoProps) {
    return <svg
        className={className}
        style={style}
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 889 193"
    >
        <text
            x="0" y="160"
            fontFamily={FONT} fontWeight="700" fontSize="190" letterSpacing="-6"
            fill="currentColor"
        >gmAdmin</text>
    </svg>;
}

//Icon + wordmark
export function LogoFullSquareGreen({ style, className }: LogoProps) {
    const gradId = useId();
    return <svg
        className={className}
        style={style}
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 1115 288"
    >
        <defs><Gradient id={gradId} /></defs>
        <IconShape gradId={gradId} />
        <text
            x="330" y="222"
            fontFamily={FONT} fontWeight="700" fontSize="236" letterSpacing="-8"
            fill={`url(#${gradId})`}
        >Admin</text>
    </svg>;
}

//Icon only
export function LogoSquareGreen({ style, className }: LogoProps) {
    const gradId = useId();
    return <svg
        className={className}
        style={style}
        xmlns="http://www.w3.org/2000/svg"
        viewBox="0 0 288 288"
    >
        <defs><Gradient id={gradId} /></defs>
        <IconShape gradId={gradId} />
    </svg>;
}
