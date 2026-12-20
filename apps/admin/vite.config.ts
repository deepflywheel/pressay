import { readFileSync } from 'node:fs';
import { resolveDevPort } from '@deepflywheel/ports';
import { darkColors, lightColors } from './src/discord-colors.generated.js';
import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

// When the specified port is occupied, it will be adjusted according to the port lease rules; dev and preview share the same lease.
const adminPort = await resolveDevPort({
  appKey: process.env.PRESSAY_PORT_LEASE_KEY ?? 'pressay',
  service: 'admin',
  port: 10042,
});

const favicon = readFileSync(
  new URL('../../packages/assets/brand/icon/favicon.svg', import.meta.url),
  'base64',
);

export default defineConfig({
  base: '/admin/',
  clearScreen: false,
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'pressay-discord-theme-color',
      transformIndexHtml: (html) =>
        html
          .replace('%PRESSAY_FAVICON%', favicon)
          .replace('%PRESSAY_DISCORD_LIGHT%', lightColors.background)
          .replace('%PRESSAY_DISCORD_DARK%', darkColors.background),
    },
  ],
  build: { outDir: 'dist', sourcemap: false },
  server: {
    port: adminPort,
    proxy: {
      '/api': {
        target: process.env['PRESSAY_SERVER_ORIGIN'] ?? 'http://127.0.0.1:10040',
        // The Admin API compares the browser's Origin with the original Host, including its port.
        changeOrigin: false,
      },
    },
  },
  preview: { port: adminPort },
});
