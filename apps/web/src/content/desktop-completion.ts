import type { Copy } from './locale-copy';
export const DESKTOP_COMPLETION = {
  title: {
    'en-US': 'Return to Pressay',
    'zh-CN': '返回 Pressay',
    'zh-TW': '返回 Pressay',
  },
  pending: {
    'en-US': 'Confirming sign-in…',
    'zh-CN': '正在确认登录…',
    'zh-TW': '正在確認登入…',
  },
  deletionHint: {
    'en-US': 'Return to Pressay to continue. Your account has not been deleted.',
    'zh-CN': '请返回 Pressay 继续操作。账户尚未删除。',
    'zh-TW': '請返回 Pressay 繼續操作。帳戶尚未刪除。',
  },
  deletionError: {
    'en-US': 'Verification was not completed. Return to Pressay to try again.',
    'zh-CN': '验证未完成，请返回 Pressay 重试。',
    'zh-TW': '驗證未完成，請返回 Pressay 重試。',
  },
  ready: {
    'en-US': 'Google verification complete',
    'zh-CN': 'Google 验证完成',
    'zh-TW': 'Google 驗證完成',
  },
  hint: {
    'en-US':
      'Continue in the Pressay app. If it did not open, use the button below. You can close this tab after signing in.',
    'zh-CN':
      '请在 Pressay App 中继续。如果 App 没有打开，请点击下方按钮。登录完成后可以关闭此标签页。',
    'zh-TW':
      '請在 Pressay App 中繼續。如果 App 沒有開啟，請點擊下方按鈕。登入完成後可以關閉此分頁。',
  },
  open: {
    'en-US': 'Open Pressay',
    'zh-CN': '打开 Pressay',
    'zh-TW': '開啟 Pressay',
  },
  invalid: {
    'en-US': 'This sign-in has expired. Open Pressay and start Google sign-in again.',
    'zh-CN': '本次登录已失效。请打开 Pressay，重新发起 Google 登录。',
    'zh-TW': '本次登入已失效。請開啟 Pressay，重新發起 Google 登入。',
  },
  failed: {
    'en-US': 'Google sign-in did not complete',
    'zh-CN': 'Google 登录未完成',
    'zh-TW': 'Google 登入未完成',
  },
  cancelled: {
    'en-US': 'Google sign-in cancelled',
    'zh-CN': '已取消 Google 登录',
    'zh-TW': '已取消 Google 登入',
  },
} satisfies Record<string, Copy>;
