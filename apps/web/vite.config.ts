import { fileURLToPath, URL } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vitest/config';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  plugins: [
    react(),
    // NFR-C02: installable PWA. Web push handlers live in public/push-sw.js, imported into the generated worker.
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.svg'],
      manifest: {
        name: 'IELTS TeachSecOps',
        short_name: 'TeachSecOps',
        lang: 'vi',
        start_url: '/',
        display: 'standalone',
        background_color: '#ffffff',
        theme_color: '#1d4ed8',
        icons: [{ src: 'icon.svg', sizes: 'any', type: 'image/svg+xml', purpose: 'any maskable' }],
      },
      // config.js is per-environment and must always come from the network, never from the precache.
      workbox: { navigateFallbackDenylist: [/^\/auth\//], importScripts: ['push-sw.js'], globIgnores: ['**/config.js'] },
    }),
  ],
  resolve: {
    alias: {
      // Pure business rules shared with Edge Functions (single implementation of every BR).
      '@domain': fileURLToPath(new URL('../../supabase/functions/_shared/domain', import.meta.url)),
    },
  },
  test: {
    environment: 'jsdom',
    setupFiles: ['./src/test-setup.ts'],
    include: ['src/**/*.test.{ts,tsx}'],
    // Tests always run in demo mode, even when .env.local points at a Supabase project.
    env: { VITE_SUPABASE_URL: '', VITE_SUPABASE_ANON_KEY: '' },
  },
});
