/// <reference types="vitest/config" />
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import { pwaManifest } from './src/pwaManifest';

// https://vite.dev/config/
export default defineConfig({
  plugins: [
    react(),
    VitePWA({
      // Custom service worker (src/sw.ts) so we can serve a dedicated offline
      // fallback page — the app is online-only by design (see DECISIONS.md).
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      registerType: 'autoUpdate',
      injectRegister: 'auto',
      // Served at /manifest.json so `curl :5173/manifest.json` resolves.
      manifestFilename: 'manifest.json',
      includeAssets: ['offline.html', 'apple-touch-icon.png'],
      manifest: pwaManifest,
      injectManifest: {
        globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
      },
      // Serve the manifest + service worker from the dev server too, so the
      // PWA is inspectable and installable without a production build.
      devOptions: {
        enabled: true,
        type: 'module',
      },
    }),
  ],
  server: {
    port: 5173,
    // Proxy API calls to the Express server during development. `/socket.io`
    // needs `ws: true` so the WebSocket upgrade for the Socket.IO connection is
    // forwarded too, letting the client connect same-origin through the proxy.
    proxy: {
      '/api': 'http://localhost:3000',
      '/socket.io': {
        target: 'http://localhost:3000',
        ws: true,
      },
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: './src/test/setup.ts',
  },
});
