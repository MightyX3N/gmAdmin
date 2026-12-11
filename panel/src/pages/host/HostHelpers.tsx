import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Section } from '@/components/gm/bits';

export type Helper = { name: string, level: string };
const LEVELS: Record<string, string> = { all: 'Everything on this server', consoleFiles: 'Console and files', look: 'Only look' };

/** Add a host server → Who else can manage it: people who help with just this one */
export default function HostHelpers({ value, onChange }: { value: Helper[], onChange: (v: Helper[]) => void }) {
    const [name, setName] = useState('');
    const [level, setLevel] = useState('all');
    return (
        <Section title="Who else can manage it">
            <p className="text-sm text-muted-foreground m-0">Admins with the Host Servers permission can always manage it. You can also let someone help with just this one, for example your web designer on the website.</p>
            <div className="flex gap-2 flex-wrap">
                <Input aria-label="Name or email" placeholder="Name or email" className="flex-1 min-w-[200px]" value={name} onChange={(e) => setName(e.target.value)} />
                <select aria-label="What they may do" className="h-10 rounded-md border border-input bg-background px-3 text-sm" value={level} onChange={(e) => setLevel(e.target.value)}>
                    {Object.entries(LEVELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
                </select>
                <Button type="button" variant="outline" disabled={!name.trim()} onClick={() => { onChange([...value, { name: name.trim(), level }]); setName(''); }}>Add</Button>
            </div>
            {value.map((h, i) => (
                <div key={i} className="flex gap-2 items-center text-sm flex-wrap"><b>{h.name}</b><span className="text-muted-foreground">{LEVELS[h.level]}</span>
                    <Button type="button" variant="ghost" size="sm" onClick={() => onChange(value.filter((_, j) => j !== i))}>Remove</Button></div>
            ))}
            <p className="text-xs text-muted-foreground m-0">They see it on their Servers page, marked Host server, and get nothing else from the host area.</p>
        </Section>
    );
}
