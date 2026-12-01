/**
 * Vite configuration used for desktop UI review.
 *
 * Same format as product build, but without the electron plugin:
 * Only the rendering layer is required for the output image, and the dev server should not automatically launch the desktop application.
 * The port uses devtools, and is staggered from the product dev server (desktop version). Both can be running simultaneously.
 */
import { resolve } from 'node:path';
import { fileURLToPath, URL } from 'node:url';

import { resolveDevPort } from '@deepflywheel/ports';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

const appRoot = fileURLToPath(new URL('.', import.meta.url));

// Adaptive when the specified port is occupied; the drawing script uses lookupDevPort to find the actual port of the same session.
const webAssetsPort = await resolveDevPort({
  appKey: process.env.PRESSAY_PORT_LEASE_KEY ?? 'pressay',
  service: 'web-assets',
  port: 10047,
});

export default defineConfig({
  root: resolve(appRoot, 'src/renderer'),
  base: './',
  publicDir: resolve(appRoot, 'public'),
  plugins: [react(), tailwindcss()],
  resolve: {
    alias: {
      // Display the production interface during review, hide the Development badge.
      '@runtime-profile-ui': resolve(
        appRoot,
        'src/renderer/shared/runtime-profile-ui/production.tsx',
      ),
      '@runtime-profile-definition': resolve(appRoot, 'src/shared/runtime-profiles/production.ts'),
      '@': resolve(appRoot, 'src'),
    },
  },
  server: { host: '127.0.0.1', port: webAssetsPort, strictPort: true },
  clearScreen: false,
});
