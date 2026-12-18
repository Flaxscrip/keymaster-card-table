import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';

export default defineConfig({
    plugins: [react()],
    define: { global: 'globalThis' },
    resolve: { alias: { buffer: 'buffer' } },
    optimizeDeps: { include: ['buffer'] },
    // Reachable from other devices on the home network, by address or by .local name.
    server: { host: true, port: 4250, allowedHosts: ['.local'] },
});
