// Serve the built Table (the dist folder) for everyday use.
//
//   npm run build && node service/serve.mjs
//
// The development server (npm run dev) sends the Table as dozens of separate,
// unminified files, about 10 MB in all, on every visit: fine on the machine
// you write code on, slow on a tablet or phone. The built Table is two files
// of about 0.3 MB once compressed, and a browser keeps them between visits.
// No dependencies: files are read and compressed once, at start and whenever
// a new build replaces them.
import { createServer, request } from 'node:http';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { brotliCompressSync, gzipSync } from 'node:zlib';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../dist');
const port = Number(process.env.TABLE_PORT) || 4250;
const TYPES = { html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8', svg: 'image/svg+xml', png: 'image/png', jpg: 'image/jpeg', ico: 'image/x-icon', json: 'application/json', woff2: 'font/woff2', webmanifest: 'application/manifest+json', map: 'application/json' };

// A plain-http Archon node that an https Table reaches through this server:
// TABLE_NODE, or the node the Table was built for (VITE_GATEKEEPER_URL in .env.local).
try { process.loadEnvFile(path.resolve(import.meta.dirname, '../.env.local')); } catch { /* no .env.local */ }
const node = /^http:\/\//.test(process.env.TABLE_NODE || process.env.VITE_GATEKEEPER_URL || '') ? new URL(process.env.TABLE_NODE || process.env.VITE_GATEKEEPER_URL) : null;

let built = '', files = new Map();
function read() {
    const stamp = String(statSync(path.join(root, 'index.html')).mtimeMs);
    if (stamp === built) return;
    const next = new Map();
    const walk = dir => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
            const full = path.join(dir, entry.name);
            if (entry.isDirectory()) { walk(full); continue; }
            const raw = readFileSync(full), ext = entry.name.split('.').pop().toLowerCase(), text = /^(html|js|css|svg|json|map|webmanifest)$/.test(ext);
            next.set('/' + path.relative(root, full).split(path.sep).join('/'), { raw, type: TYPES[ext] || 'application/octet-stream', gzip: text ? gzipSync(raw, { level: 9 }) : null, br: text ? brotliCompressSync(raw) : null });
        }
    };
    walk(root);
    files = next; built = stamp;
}
try { read(); } catch { console.log(`No built Table at ${root}. Run "npm run build" first.`); process.exit(1); }

createServer((req, res) => {
    try { read(); } catch { /* a build is being written: keep serving the last one */ }
    const asked = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    // /node/… is passed on to the node, as it is, and its answer passed back.
    if (node && asked.startsWith('/node/')) {
        const { host: _host, connection: _connection, ...headers } = req.headers;
        const onward = request({ host: node.hostname, port: node.port || 80, method: req.method, path: req.url.slice('/node'.length), headers: { ...headers, host: node.host } }, answer => {
            res.writeHead(answer.statusCode, answer.headers);
            answer.pipe(res);
        });
        onward.on('error', () => { if (!res.headersSent) res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: `The node at ${node.host} did not answer.` })); });
        req.pipe(onward);
        return;
    }
    // A Table opened with ?timing reports where its time went (see src/timing.ts).
    if (asked === '/_timing' && req.method === 'POST') {
        let body = '';
        req.on('data', piece => { if (body.length < 8000) body += piece; }).on('end', () => { console.log(`--- timing ${new Date().toISOString()}\n${body.slice(0, 8000)}`); res.writeHead(204).end(); });
        return;
    }
    // The Table is one page: any path that isn't a file is the page itself.
    const name = files.has(asked) ? asked : path.extname(asked) ? null : '/index.html', file = name && files.get(name);
    // The page, icons and manifest are few and worth a line each in the log: they
    // show what a browser asked for when it kept the Table as an app.
    if (!asked.startsWith('/assets/')) console.log(`${new Date().toISOString()} ${req.method} ${asked} ${file ? 200 : 404} ${String(req.headers['user-agent'] || '').slice(0, 90)}`);
    if (!file || !['GET', 'HEAD'].includes(req.method)) { res.writeHead(file ? 405 : 404).end(); return; }
    const takes = String(req.headers['accept-encoding'] || ''), packed = file.br && /\bbr\b/.test(takes) ? 'br' : file.gzip && /\bgzip\b/.test(takes) ? 'gzip' : '';
    const body = packed ? file[packed] : file.raw;
    res.writeHead(200, {
        'content-type': file.type, 'content-length': body.length, vary: 'accept-encoding', ...(packed ? { 'content-encoding': packed } : {}),
        // Built files carry a fingerprint in their name and never change; the page that names them is always asked for again.
        'cache-control': name.startsWith('/assets/') ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    res.end(req.method === 'HEAD' ? undefined : body);
}).listen(port, () => console.log(`The Table is served from ${root} on port ${port}${node ? `; /node goes to ${node.host}` : ''}`));
