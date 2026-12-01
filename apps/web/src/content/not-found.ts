import type { Copy } from './locale-copy';

/**
 * 404 Page's Fully Visible User-Visible Text.
 *
 * Most people who have reached this point have clicked on a expired link, rather than entering the wrong address.
 * So, the copywriting offers a solution rather than an apology: a brief explanation followed by a "back to homepage" link, without a search box or a sitemap.
 */

export const NOT_FOUND_META: { title: Copy; description: Copy } = {
  title: {
    'zh-CN': '页面不存在 — Pressay',
    'en-US': 'Page not found — Pressay',
    'zh-TW': '找不到頁面 — Pressay',
  },
  description: {
    'zh-CN': '这个页面不存在。返回 Pressay 首页。',
    'en-US': 'This page does not exist. Return to the Pressay home page.',
    'zh-TW': '此頁面不存在。返回 Pressay 首頁。',
  },
};

export const NOT_FOUND_PAGE: { heading: Copy; body: Copy; action: Copy } = {
  heading: {
    'zh-CN': '未找到此页面',
    'en-US': 'Page not found',
    'zh-TW': '找不到此頁面',
  },
  body: {
    'zh-CN': '链接可能已经过期，或者地址少了一截。',
    'en-US': 'The link may have expired or the address may be incomplete.',
    'zh-TW': '連結可能已過期，或網址不完整。',
  },
  action: {
    'zh-CN': '返回首页',
    'en-US': 'Back to home',
    'zh-TW': '返回首頁',
  },
};
