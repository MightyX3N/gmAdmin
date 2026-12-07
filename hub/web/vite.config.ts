import path from 'node:path';
import fs from 'node:fs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react-swc';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));

const license = fs.readFileSync(path.resolve(here, '../../LICENSE'), 'utf8').trim().split('\n').join('\n * ');

export default defineConfig({
    root: here,
    base: '/',
    plugins: [react()],
    clearScreen: false,
    css: { postcss: path.resolve(here) },
    resolve: {
        alias: {
            //the panel's components and styles, so the hub looks the same
            '@': path.resolve(here, '../../panel/src'),
            '@shared': path.resolve(here, '../../shared'),
            '@hub': path.resolve(here, 'src'),
        },
    },
    build: {
        outDir: path.resolve(here, '../../dist-hub/web'),
        emptyOutDir: true,
        chunkSizeWarningLimit: 2000,
        rollupOptions: {
            output: {
                banner: `/*!\n * gmAdmin Hub - https://github.com/MightyX3N/gmAdmin\n *\n * ${license}\n */`,
            },
        },
    },
    server: {
        proxy: {
            '/api': { target: 'http://127.0.0.1:8000', ws: true },
        },
    },
});
