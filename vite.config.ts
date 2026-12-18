import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';

// Extra host names this dev server answers to, e.g. a Tailscale machine name:
// TABLE_HOSTS=myhost,myhost.example.ts.net in .env.local
const extraHosts = (loadEnv('development', process.cwd(), 'TABLE_').TABLE_HOSTS || '').split(',').map(h => h.trim()).filter(Boolean);

export default defineConfig({
    plugins: [react()],
    define: { global: 'globalThis' },
    resolve: { alias: { buffer: 'buffer' } },
    optimizeDeps: { include: ['buffer'] },
    // Reachable from other devices on the home network, by address or by .local name,
    // and over a private overlay network by the names in TABLE_HOSTS.
    server: { host: true, port: 4250, allowedHosts: ['.local', ...extraHosts] },
});
