import type { Copy } from './locale-copy';

/**
 * All user-visible text on the login page.
 *
 * Half of the text on the login page will be sent to the inline script by `define:vars` during execution, along with various notifications such as success, failure, countdown, etc.
 * Explanation of each error code). This type of text is most likely to be overlooked: it does not appear in the initial HTML, and is not visible during manual comparison of the three languages.
 * The error will only be revealed if it is actually triggered. After moving into the content module, they are all `Copy`, just like the title.
 * `copy-parity` door control: check for empty entries, character validation, and interpolation.
 */

export const LOGIN_META: { title: Copy; description: Copy } = {
  title: {
    'zh-CN': '登录 — Pressay',
    'en-US': 'Sign in — Pressay',
    'zh-TW': '登入 — Pressay',
  },
  description: {
    'zh-CN': '使用邮箱一次性验证码登录 Pressay。',
    'en-US': 'Sign in to Pressay with a one-time email code.',
    'zh-TW': '使用信箱一次性驗證碼登入 Pressay。',
  },
};

export const LOGIN_PAGE: {
  heading: Copy;
  intro: Copy;
  email: Copy;
  send: Copy;
  codeTitle: Copy;
  code: Copy;
  verify: Copy;
  change: Copy;
  resend: Copy;
  sent: Copy;
  expiry: Copy;
} = {
  heading: {
    'zh-CN': '登录 Pressay',
    'en-US': 'Sign in to Pressay',
    'zh-TW': '登入 Pressay',
  },
  intro: {
    'zh-CN': '已有 Pressay 账号？请用原来的方式登录。',
    'en-US': 'Already have a Pressay account? Use your usual sign-in method.',
    'zh-TW': '已有 Pressay 帳號？請用原來的方式登入。',
  },
  email: {
    'zh-CN': '邮箱',
    'en-US': 'Email',
    'zh-TW': '信箱',
  },
  send: {
    'zh-CN': '获取验证码',
    'en-US': 'Send code',
    'zh-TW': '取得驗證碼',
  },
  codeTitle: {
    'zh-CN': '输入验证码',
    'en-US': 'Enter verification code',
    'zh-TW': '輸入驗證碼',
  },
  code: {
    'zh-CN': '六位验证码',
    'en-US': 'Six-digit code',
    'zh-TW': '六位數驗證碼',
  },
  verify: {
    'zh-CN': '登录',
    'en-US': 'Sign in',
    'zh-TW': '登入',
  },
  change: {
    'zh-CN': '更换邮箱',
    'en-US': 'Change email',
    'zh-TW': '更換信箱',
  },
  resend: {
    'zh-CN': '重新发送',
    'en-US': 'Resend code',
    'zh-TW': '重新傳送',
  },
  sent: {
    'zh-CN': '验证码已发送至 {email}',
    'en-US': 'We sent a code to {email}',
    'zh-TW': '驗證碼已傳送至 {email}',
  },
  expiry: {
    'en-US': 'The code expires in 10 minutes.',
    'zh-CN': '验证码 10 分钟内有效。',
    'zh-TW': '驗證碼 10 分鐘內有效。',
  },
};

/**
 * Runtime Status Description.
 * `countdown` Includes two interpolations: `{label}` (button text) and `{seconds}` (remaining seconds).
 * The three languages must use the same set of placeholders; otherwise, the countdown will render a literal `{seconds}`.
 */
export const LOGIN_STATUS: { failed: Copy; signingIn: Copy; countdown: Copy } = {
  failed: {
    'zh-CN': '无法登录，请检查验证码后再试一次。',
    'en-US': 'Could not sign in. Check the code or try again.',
    'zh-TW': '無法登入，請檢查驗證碼後再試一次。',
  },
  /** Authorization backtracking and waiting on the login page upon reaching the App handover. */
  signingIn: {
    'zh-CN': '正在登录…',
    'en-US': 'Signing in…',
    'zh-TW': '正在登入…',
  },
  countdown: {
    'zh-CN': '{label}（{seconds} 秒）',
    'en-US': '{label} ({seconds}s)',
    'zh-TW': '{label}（{seconds} 秒）',
  },
};

/**
 * Localized explanation based on contract error codes.
 *
 * The key names correspond word-for-word to `ApiErrorCode`, but `Record<ApiErrorCode, Copy>` is deliberately not used here:
 * The page only explains these four types of errors that users can handle themselves. All other error codes are categorized under `LOGIN_STATUS.failed`.
 * User actions are derived only from the `API_ERROR_ACTION` of the contract package—the page does not decide what to do based on code branches.
 */
export const LOGIN_ERRORS: {
  otpInvalid: Copy;
  otpExpired: Copy;
  rateLimited: Copy;
  undeliverable: Copy;
} = {
  otpInvalid: {
    'zh-CN': '验证码不正确，请确认后再试一次。',
    'en-US': 'That code is incorrect. Check it and try again.',
    'zh-TW': '驗證碼不正確，請確認後再試一次。',
  },
  otpExpired: {
    'zh-CN': '验证码已过期，请重新获取。',
    'en-US': 'This code expired. Request a new one.',
    'zh-TW': '驗證碼已過期，請重新取得。',
  },
  rateLimited: {
    'zh-CN': '请求过于频繁，请稍候再重新发送。',
    'en-US': 'Too many requests. Wait a moment before resending.',
    'zh-TW': '要求過於頻繁，請稍候再重新傳送。',
  },
  undeliverable: {
    'zh-CN': '验证码暂时无法送达，请稍候再试。',
    'en-US': 'The code could not be delivered right now. Try again in a moment.',
    'zh-TW': '驗證碼暫時無法送達，請稍候再試。',
  },
};

export const LOGIN_METHOD = {
  apple: { 'en-US': 'Continue with Apple', 'zh-CN': '使用 Apple 继续', 'zh-TW': '使用 Apple 繼續' },
  appleFailed: {
    'en-US': 'Apple sign-in did not finish. Try again or choose another method.',
    'zh-CN': 'Apple 登录未完成，请重试或选择其他方式。',
    'zh-TW': 'Apple 登入未完成，請重試或選擇其他方式。',
  },
  google: {
    'en-US': 'Continue with Google',
    'zh-CN': '使用 Google 继续',
    'zh-TW': '使用 Google 繼續',
  },
  or: { 'en-US': 'or', 'zh-CN': '或', 'zh-TW': '或' },
  consent: {
    'en-US': 'By continuing, you agree to the',
    'zh-CN': '继续即表示你同意',
    'zh-TW': '繼續即表示你同意',
  },
  terms: { 'en-US': 'Terms of service', 'zh-CN': '服务条款', 'zh-TW': '服務條款' },
  and: { 'en-US': 'and', 'zh-CN': '和', 'zh-TW': '和' },
  privacy: { 'en-US': 'Privacy policy', 'zh-CN': '隐私政策', 'zh-TW': '隱私政策' },
  back: { 'en-US': 'Back', 'zh-CN': '返回', 'zh-TW': '返回' },
  googleFailed: {
    'en-US': 'Google sign-in did not finish. Try again or continue with email.',
    'zh-CN': 'Google 登录未完成，可重试或使用邮箱继续。',
    'zh-TW': 'Google 登入未完成，可重試或使用信箱繼續。',
  },
} satisfies Record<string, Copy>;
