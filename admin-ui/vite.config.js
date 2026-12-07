import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';

// The console lives under /admin: Express serves dist/ there. In development, `npm run dev` proxies the API to Praxon.
export default defineConfig({
  base: '/admin/',
  plugins: [react(), tailwindcss()],
  build: { outDir: 'dist', emptyOutDir: true, sourcemap: false, assetsInlineLimit: 0, modulePreload: { polyfill: false } },
  server: {
    port: 5173,
    proxy: {
      '/admin/api': { target: 'http://127.0.0.1:8080', changeOrigin: false },
      // The assistant's WebSocket (the chat page). Without this entry the page stays "Sin conexión" in development.
      '/ws': { target: 'ws://127.0.0.1:8080', ws: true, changeOrigin: false },
    },
  },
});
