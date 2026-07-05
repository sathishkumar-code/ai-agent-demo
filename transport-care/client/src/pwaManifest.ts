import type { ManifestOptions } from 'vite-plugin-pwa';

// Web app manifest for installability. Shared between the Vite build config
// (vite.config.ts) and its test so the contract stays verifiable.
export const pwaManifest: Partial<ManifestOptions> = {
  name: 'TransportCare',
  short_name: 'TransportCare',
  description: 'Nursing facility transport management',
  theme_color: '#1e293b',
  background_color: '#0f172a',
  display: 'standalone',
  start_url: '/',
  scope: '/',
  icons: [
    { src: 'pwa-192x192.png', sizes: '192x192', type: 'image/png' },
    { src: 'pwa-512x512.png', sizes: '512x512', type: 'image/png' },
    {
      src: 'pwa-maskable-512x512.png',
      sizes: '512x512',
      type: 'image/png',
      purpose: 'maskable',
    },
  ],
};
