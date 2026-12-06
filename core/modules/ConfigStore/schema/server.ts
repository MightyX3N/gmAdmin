import { z } from "zod";
import { typeDefinedConfig, typeNullableConfig } from "./utils";
import { SYM_FIXER_DEFAULT, SYM_FIXER_FATAL } from "@lib/symbols";


const dataPath = typeNullableConfig({
    name: 'Server Data Path',
    default: null,
    validator: z.string().min(1).nullable(),
    fixer: SYM_FIXER_FATAL,
});

const cfgPath = typeDefinedConfig({
    name: 'CFG File Path',
    default: 'garrysmod/cfg/server.cfg',
    validator: z.string().min(1),
    fixer: SYM_FIXER_FATAL,
});

const startupArgs = typeDefinedConfig({
    name: 'Startup Arguments',
    default: [],
    validator: z.string().array(),
    fixer: SYM_FIXER_DEFAULT,
});

const game = typeDefinedConfig({
    name: 'Game',
    default: 'gmod',
    validator: z.string().regex(/^[a-z0-9_-]{2,32}$/),
    fixer: SYM_FIXER_DEFAULT,
});

const gameSettings = typeDefinedConfig({
    name: 'Game Settings',
    default: {} as Record<string, string | number | boolean>,
    validator: z.record(z.union([z.string(), z.number(), z.boolean()])),
    fixer: SYM_FIXER_DEFAULT,
});

const onesync = typeDefinedConfig({
    name: 'OneSync',
    default: 'on',
    validator: z.enum(['on', 'legacy', 'off']),
    fixer: SYM_FIXER_FATAL,
});

const autoStart = typeDefinedConfig({
    name: 'Autostart',
    default: true,
    validator: z.boolean(),
    fixer: SYM_FIXER_DEFAULT,
});

const quiet = typeDefinedConfig({
    name: 'Quiet Mode',
    default: false,
    validator: z.boolean(),
    fixer: SYM_FIXER_DEFAULT,
});

const shutdownNoticeDelayMs = typeDefinedConfig({
    name: 'Shutdown Notice Delay',
    default: 5000,
    validator: z.number().int().min(0).max(60_000),
    fixer: SYM_FIXER_DEFAULT,
});

const restartSpawnDelayMs = typeDefinedConfig({
    name: 'Restart Spawn Delay',
    default: 500,
    validator: z.number().int().min(0).max(15_000),
    fixer: SYM_FIXER_DEFAULT,
});


export default {
    dataPath,
    cfgPath,
    game,
    gameSettings,
    startupArgs,
    onesync,
    autoStart,
    quiet,
    shutdownNoticeDelayMs,
    restartSpawnDelayMs,
} as const;
