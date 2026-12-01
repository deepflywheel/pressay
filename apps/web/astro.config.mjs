// @ts-check
import react from '@astrojs/react';
import sitemap from '@astrojs/sitemap';
import tailwindcss from '@tailwindcss/vite';
import { defineConfig } from 'astro/config';
import { resolveDevPort } from '@deepflywheel/ports';
import { webDist } from './scripts/artifact-paths.mjs';
import { devServerOrigin } from './scripts/dev-server-origin.mjs';

// When the specified port is occupied, adapt according to the port lease rules.
const webPort = await resolveDevPort({
  appKey: process.env.PRESSAY_PORT_LEASE_KEY ?? 'pressay',
  service: 'web',
  port: 10041,
});

/**
 * The website is still a pure static site: the beta login page only calls Pressay Server, and the site files are authenticated by Nginx before being returned.
 * Astro does not hold account status, nor does it introduce server-side rendering.
 * Therefore, choosing Astro instead of an application framework results in a bunch of HTML.
 * It can be deployed on any static hosting platform, and there will be no coupling like "the website goes down and the product becomes unusable".
 */
export default defineConfig({
  site: process.env.PRESSAY_SITE_ORIGIN ?? 'https://pressay.ai',
  // The development completion page of OAuth always returns to 127.0.0.1; explicitly bind IPv4 to avoid using the default hostname.
  // After resolving to ::1, the browser accessing 127.0.0.1 results in a connection refused error.
  server: { host: '127.0.0.1', port: webPort },
  outDir: webDist,
  build: { format: 'directory' },
  // The robots.txt file has indicated the existence of sitemap-index.xml; without it, it would be like pointing to a 404 error page.
  integrations: [
    // HeroUI is a React component library: during the build process, it renders as complete HTML.
    // Only the interactive components with client:* directives are activated in the browser, and the content page does not rely on client-side rendering.
    react(),
    sitemap({
      /*
       * Content page only.
       *
       * 404: The content is not available. The login and account pages have been marked as noindex at the page level. Adding a sitemap is like saying "don't include it".
       * Add the "Please Come Collect" list. The root path `/` is the language gateway (skipped before drawing), so leave it in the sitemap.
       * The i18n plugin will send a `hreflang="en"` to it according to defaultLocale, which will collide with the `/en/` in terms of two URLs in the same language.
       * ——A self-contradictory hreflang cluster will be ignored by search engines. It is sufficient for the gateway to use x-default in the <head> of each page to refer to the past.
       * Non-prefixed same-page gateways (such as /privacy/) are not considered content pages; only addresses with a language prefix are accepted.
       */
      filter: (url) =>
        /^https:\/\/pressay\.ai\/(?:en|zh-hans|zh-hant)\//u.test(url) &&
        !/\/(?:404|login|login-complete|desktop-login|claim-pro|subscribe|billing-subscription|billing(?:\/return)?|account|download\/ready|download\/windows\/ready)\/$/u.test(
          url,
        ),
      // Treat all languages equally: Let the sitemap generate hreflang links for itself, rather than relying solely on the one set in the <head> of each page.
      i18n: {
        defaultLocale: 'en',
        locales: { en: 'en', 'zh-hans': 'zh-Hans', 'zh-hant': 'zh-Hant' },
      },
    }),
  ],
  vite: {
    plugins: [tailwindcss()],
    // During local integration, maintain the same origin /api path as production, and cookies are not cross-origin.
    server: { strictPort: true, proxy: { '/api': devServerOrigin() } },
  },
});
