import sitemap from '@astrojs/sitemap';
import starlight from '@astrojs/starlight';
import { defineConfig } from 'astro/config';
import starlightThemeNova from 'starlight-theme-nova';

const base = '/docs/';
const locales = {
  en: { label: 'English', lang: 'en' },
  'zh-hans': { label: '简体中文', lang: 'zh-CN' },
  'zh-hant': { label: '繁體中文', lang: 'zh-TW' },
};

export default defineConfig({
  site: process.env.PRESSAY_SITE_ORIGIN || 'https://pressay.ai',
  base,
  trailingSlash: 'always',
  outDir: '../../artifacts/docs/build/dist',
  server: { host: '127.0.0.1', port: 10043 },
  integrations: [
    sitemap({
      filter: (page) => new URL(page).pathname !== base,
      i18n: {
        defaultLocale: 'en',
        locales: Object.fromEntries(Object.entries(locales).map(([key, { lang }]) => [key, lang])),
      },
    }),
    starlight({
      title: 'Pressay',
      logo: { src: '../../packages/assets/brand/logo/wordmark.svg', replacesTitle: true },
      customCss: ['/src/styles/docs.css'],
      // Nova sets data-theme independently and keeps its own light/dark preference.
      head: [
        { tag: 'script', content: "document.documentElement.dataset.designTheme = 'discord';" },
      ],
      defaultLocale: 'en',
      locales,
      routeMiddleware: './src/seo.ts',
      social: [
        { icon: 'github', label: 'GitHub', href: 'https://github.com/deepflywheel/pressay' },
      ],
      editLink: { baseUrl: 'https://github.com/deepflywheel/pressay/edit/main/apps/docs/' },
      plugins: [starlightThemeNova()],
      sidebar: [
        {
          label: 'Get started',
          translations: { 'zh-CN': '入门', 'zh-TW': '入門' },
          items: [{ slug: 'index' }, { slug: 'quick-start' }, { slug: 'platform-support' }],
        },
        {
          label: 'Platform guides',
          translations: { 'zh-CN': '平台指南', 'zh-TW': '平台指南' },
          items: [{ slug: 'macos' }, { slug: 'windows' }, { slug: 'ios' }, { slug: 'android' }],
        },
        {
          label: 'Server & support',
          translations: { 'zh-CN': '部署与排查', 'zh-TW': '部署與疑難排解' },
          items: [{ slug: 'self-hosting' }, { slug: 'troubleshooting' }],
        },
        {
          label: 'Project',
          translations: { 'zh-CN': '项目', 'zh-TW': '專案' },
          items: [{ slug: 'contributing' }],
        },
      ],
    }),
  ],
});
