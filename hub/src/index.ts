import fs from 'node:fs';
import path from 'node:path';
import http from 'node:http';
import Koa from 'koa';
import bodyParser from 'koa-bodyparser';
import { hubBuildText, hubConfig } from './config';
import { openDb, run } from './db';
import { authRouter } from './routes/auth';
import { clientRouter } from './routes/client';
import { adminRouter, applicationRouter } from './routes/admin';
import { remoteRouter } from './routes/remote';
import { attachConsoleProxy } from './consoleProxy';
import { initLocalNode } from './localNode';
import { resumeInstallWatches } from './installWatch';

/**
 * gmAdmin Hub: the server list, accounts and nodes in front of the per-server gmAdmin panels.
 */
openDb(hubConfig.dataDir);

const app = new Koa();
app.proxy = hubConfig.trustProxy;

//Security headers for every response
app.use(async (ctx, next) => {
    await next();
    ctx.set('X-Content-Type-Options', 'nosniff');
    ctx.set('Referrer-Policy', 'same-origin');
    if (!ctx.path.startsWith('/api/')) ctx.set('X-Frame-Options', 'SAMEORIGIN');
});

//Wings sends some POSTs with an empty or "null" body: treat those as {}
app.use(bodyParser({
    jsonLimit: '4mb',
    enableTypes: ['json'],
    strict: false,
    onerror: (_err, ctx) => {
        ctx.throw(400, 'Invalid JSON body.');
    },
}));
app.use(async (ctx, next) => {
    if (ctx.request.body === null || typeof ctx.request.body !== 'object') (ctx.request as any).body = {};
    await next();
});

for (const router of [authRouter(), clientRouter(), adminRouter(), applicationRouter(), remoteRouter()]) {
    app.use(router.routes());
    app.use(router.allowedMethods());
}

//Unknown API routes
app.use(async (ctx, next) => {
    if (ctx.path.startsWith('/api/')) {
        ctx.status = 404;
        ctx.body = { error: 'Not found.' };
        return;
    }
    await next();
});

//The web page (a single page app): files, and index.html for everything else
const mime: Record<string, string> = {
    '.js': 'text/javascript', '.css': 'text/css', '.html': 'text/html; charset=utf-8', '.svg': 'image/svg+xml',
    '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.json': 'application/json', '.txt': 'text/plain',
};
app.use(async (ctx) => {
    if (ctx.method !== 'GET' && ctx.method !== 'HEAD') {
        ctx.status = 404;
        return;
    }
    const rel = path.normalize(decodeURIComponent(ctx.path)).replace(/^([/\\])+/, '');
    let file = path.join(hubConfig.webDir, rel);
    if (!file.startsWith(hubConfig.webDir + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
        file = path.join(hubConfig.webDir, 'index.html');
        if (!fs.existsSync(file)) {
            ctx.status = 500;
            ctx.body = 'The hub page is missing (build it first).';
            return;
        }
        ctx.set('Cache-Control', 'no-cache');
    } else if (rel.startsWith('assets/')) {
        ctx.set('Cache-Control', 'public, max-age=31536000, immutable');
    }
    ctx.type = mime[path.extname(file)] ?? 'application/octet-stream';
    ctx.body = fs.createReadStream(file);
});

//Old sessions
setInterval(() => run('DELETE FROM sessions WHERE expires_at < ?', Date.now()), 3600_000).unref();

const server = http.createServer(app.callback());
attachConsoleProxy(server, hubConfig.publicUrl);
server.listen(hubConfig.port, hubConfig.host, () => {
    console.log(`gmAdmin Hub ${hubBuildText()} listening on http://${hubConfig.host}:${hubConfig.port} (public address: ${hubConfig.publicUrl()})`);
    void initLocalNode().then(() => resumeInstallWatches());
});
