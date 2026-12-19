import type { Copy } from './locale-copy';

/**
 * All user-visible text on the service status page.
 *
 * The page does not initiate Ops detection from the visitor's browser; the text only indicates that the website has been loaded.
 * As well as checking the account, API, and voice during actual use.
 */

export const STATUS_META: { title: Copy; description: Copy } = {
  title: {
    'zh-CN': '服务状态 — Pressay',
    'en-US': 'Status — Pressay',
    'zh-TW': '服務狀態 — Pressay',
  },
  description: {
    'zh-CN': 'Pressay 当前服务状态。',
    'en-US': 'Current Pressay service status.',
    'zh-TW': 'Pressay 目前服務狀態。',
  },
};

export const STATUS_PAGE: {
  heading: Copy;
  summary: Copy;
  detail: Copy;
  web: Copy;
  api: Copy;
  voice: Copy;
  loaded: Copy;
  checkedWhenUsed: Copy;
  checkedOnRequest: Copy;
} = {
  heading: {
    'zh-CN': '服务状态',
    'en-US': 'Service status',
    'zh-TW': '服務狀態',
  },
  summary: {
    'zh-CN': '服务在使用时检查',
    'en-US': 'Services are checked when used',
    'zh-TW': '服務在使用時檢查',
  },
  detail: {
    'zh-CN': '此页仅确认官网已加载，不会检测其他服务。',
    'en-US': 'This page only confirms that the Pressay website loaded.',
    'zh-TW': '此頁僅確認官網已載入，不會檢測其他服務。',
  },
  web: {
    'zh-CN': '官网',
    'en-US': 'Website',
    'zh-TW': '官網',
  },
  api: {
    'zh-CN': '账户与 API',
    'en-US': 'Account & API',
    'zh-TW': '帳戶與 API',
  },
  voice: {
    'zh-CN': '语音处理',
    'en-US': 'Voice processing',
    'zh-TW': '語音處理',
  },
  loaded: {
    'zh-CN': '已加载',
    'en-US': 'Loaded',
    'zh-TW': '已載入',
  },
  checkedWhenUsed: {
    'zh-CN': '使用时检查',
    'en-US': 'Checked when used',
    'zh-TW': '使用時檢查',
  },
  checkedOnRequest: {
    'zh-CN': '每次请求时检查',
    'en-US': 'Checked on each request',
    'zh-TW': '每次請求時檢查',
  },
};
