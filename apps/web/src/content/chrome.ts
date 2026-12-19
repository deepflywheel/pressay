import { PREFIXES, type SiteLocale } from '../lib/site-locale';
import type { Copy } from './locale-copy';

// Shared by the site navigation, download page, privacy section and llms.txt.
export const SOURCE_CODE_URL = 'https://github.com/deepflywheel/pressay';

export const VOICE_FLOW_URL = `${SOURCE_CODE_URL}/blob/main/docs/architecture.md#voice-and-data-flow`;
export const selfHostingUrl = (locale: SiteLocale) =>
  `${SOURCE_CODE_URL}/blob/main/apps/docs/src/content/docs/${PREFIXES[locale]}/self-hosting.md`;

export const HEADER: {
  /** The accessible name for the logo link, which is not displayed on the screen but can be read out by a screen reader, should also be provided in all three languages. */
  home: Copy;
  features: Copy;
  open: Copy;
  menu: Copy;
  pricing: Copy;
  language: Copy;
  /**
   * “Follow the system” option. Click on interface language; it will display the current interpretation results in the language of the interface.
   * Therefore, with `{value}` interpolation: during the build phase, the page language is used as a placeholder, and after the script arrives, the parsing result in the browser language is used.
   */
  followSystem: Copy;
  /** When logged in, the user icon for downloading CTA is replaced with an accessible name; the menu includes an email option and "Log Out". A confirmation message is displayed before logging out. */
  account: Copy;
  signOut: Copy;
  signOutTitle: Copy;
  signOutBody: Copy;
  signOutConfirm: Copy;
  cancel: Copy;
} = {
  home: {
    'zh-CN': 'Pressay 首页',
    'en-US': 'Pressay home',
    'zh-TW': 'Pressay 首頁',
  },
  menu: { 'zh-CN': '网站导航', 'en-US': 'Main navigation', 'zh-TW': '網站導覽' },
  open: { 'zh-CN': '开源与隐私', 'en-US': 'Open Source & Privacy', 'zh-TW': '開源與隱私' },
  features: { 'zh-CN': '功能', 'en-US': 'Features', 'zh-TW': '功能' },
  pricing: {
    'zh-CN': '定价',
    'en-US': 'Pricing',
    'zh-TW': '定價',
  },
  language: {
    'zh-CN': '语言',
    'en-US': 'Language',
    'zh-TW': '語言',
  },
  followSystem: {
    'zh-CN': '跟随系统（{value}）',
    'en-US': 'Follow system ({value})',
    'zh-TW': '跟隨系統（{value}）',
  },
  account: {
    'zh-CN': '账户',
    'en-US': 'Account',
    'zh-TW': '帳戶',
  },
  signOut: {
    'zh-CN': '登出',
    'en-US': 'Sign out',
    'zh-TW': '登出',
  },
  signOutTitle: {
    'zh-CN': '要登出 Pressay 吗？',
    'en-US': 'Sign out of Pressay?',
    'zh-TW': '要登出 Pressay 嗎？',
  },
  signOutBody: {
    'zh-CN': '你可以随时重新登录。',
    'en-US': 'You can sign in again at any time.',
    'zh-TW': '你可以隨時重新登入。',
  },
  signOutConfirm: {
    'zh-CN': '登出',
    'en-US': 'Sign out',
    'zh-TW': '登出',
  },
  cancel: {
    'zh-CN': '取消',
    'en-US': 'Cancel',
    'zh-TW': '取消',
  },
};

export const FOOTER_GROUPS = {
  privacy: { 'zh-CN': '安全与隐私', 'en-US': 'Security & privacy', 'zh-TW': '安全與隱私' },
  legal: { 'zh-CN': '条款与政策', 'en-US': 'Legal', 'zh-TW': '條款與政策' },
  product: { 'zh-CN': '产品', 'en-US': 'Product', 'zh-TW': '產品' },
  support: { 'zh-CN': '支持', 'en-US': 'Support', 'zh-TW': '支援' },
} satisfies Record<string, Copy>;

export const FOOTER: {
  trust: Copy;
  privacy: Copy;
  terms: Copy;
  download: Copy;
  pricing: Copy;
  help: Copy;
  docs: Copy;
  updates: Copy;
  contact: Copy;
} = {
  trust: {
    'zh-CN': '数据安全',
    'en-US': 'Data security',
    'zh-TW': '資料安全',
  },
  privacy: {
    'zh-CN': '隐私政策',
    'en-US': 'Privacy policy',
    'zh-TW': '隱私權政策',
  },
  terms: {
    'zh-CN': '服务条款',
    'en-US': 'Terms',
    'zh-TW': '服務條款',
  },
  download: {
    'zh-CN': '下载',
    'en-US': 'Download',
    'zh-TW': '下載',
  },
  pricing: {
    'zh-CN': '定价',
    'en-US': 'Pricing',
    'zh-TW': '定價',
  },
  help: {
    'zh-CN': '帮助中心',
    'en-US': 'Help center',
    'zh-TW': '幫助中心',
  },
  docs: {
    'zh-CN': '开发者文档',
    'en-US': 'Developer docs',
    'zh-TW': '開發者文件',
  },
  contact: {
    'zh-CN': '联系我们',
    'en-US': 'Contact us',
    'zh-TW': '聯絡我們',
  },
  updates: {
    'zh-CN': '产品更新',
    'en-US': "What's new",
    'zh-TW': '產品更新',
  },
};
