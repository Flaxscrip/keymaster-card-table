import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';

// Extra host names this dev server answers to, e.g. a Tailscale machine name:
// TABLE_HOSTS=myhost,myhost.example.ts.net in .env.local
const extraHosts = (loadEnv('development', process.cwd(), 'TABLE_').TABLE_HOSTS || '').split(',').map(h => h.trim()).filter(Boolean);

export default defineConfig({
    plugins: [react()],
    define: { global: 'globalThis' },
    resolve: {
        alias: [
            { find: 'buffer', replacement: 'buffer' },
            // The wallet's passphrase lock, done by the browser itself where it can: see src/fast-pbkdf2.ts.
            { find: /^@noble\/hashes\/pbkdf2(\.js)?$/, replacement: fileURLToPath(new URL('./src/fast-pbkdf2.ts', import.meta.url)) },
        ],
    },
    optimizeDeps: { include: ['buffer'] },
    // Reachable from other devices on the home network, by address or by .local name,
    // and over a private overlay network by the names in TABLE_HOSTS.
    server: { host: true, port: 4250, allowedHosts: ['.local', ...extraHosts] },
});
