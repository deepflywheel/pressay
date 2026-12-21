import { lightColors } from './discord-colors.generated.js';
import { OTP_WORDMARK_PNG } from './wordmark.generated.js';
import type { DisplayLocale, EmailOtpPurpose } from '@pressay/contracts';

import { getServerEnv } from '../../config/env.js';
import { logServerEvent } from '../../platform/logger.js';
import {
  AUTH_EMAIL_OTP_OUTBOUND_CHANNEL,
  notifyLocalOtp,
  sendUserVisibleMail,
} from '../../platform/user-visible-outbound.js';

/**
 * Verification email delivery.
 *
 * The product only generates business content; the sender identity and provider are fixed at the Pressay Server assembly layer.
 * When mail falls back to the local sink, also surface the code through macOS notifications.
 */

interface OtpEmailContent {
  readonly subject: string;
  readonly html: string;
  readonly text: string;
}

/**
 * Five fields for email copywriting. `{code}` and `{ttlMinutes}` are interpolation placeholders, and the three languages must be consistent in form—
 * It's better to write templates rather than template strings, so the placeholder collection deserves to be credited (tests/auth/otp-mailer.test.ts).
 */
interface OtpEmailCopy {
  readonly subject: string;
  readonly heading: string;
  readonly body: string;
  readonly security: string;
  readonly help: string;
}

// Security and support guidance are identical for every delivery purpose.
const guidance = {
  'en-US': {
    security:
      "If you didn't request this code, you can safely ignore this email. Never share this code with anyone. Pressay Support will never ask you for it.",
    help: 'Need help? Reply directly to this email.',
  },
  'zh-CN': {
    security:
      '如果不是你本人发起，请忽略本邮件。请勿向任何人分享验证码，Pressay 支持团队也不会向你索取验证码。',
    help: '如需帮助，可直接回复本邮件。',
  },
  'zh-TW': {
    security:
      '如果不是你本人發起，請忽略這封郵件。請勿向任何人分享驗證碼，Pressay 支援團隊也不會向你索取驗證碼。',
    help: '如需協助，可直接回覆這封郵件。',
  },
};

type DeliveryTemplate = EmailOtpPurpose | 'legacy';

const OTP_EMAIL_COPY = {
  neutral: {
    'en-US': {
      subject: '{code} is your Pressay verification code',
      heading: 'Verify your identity',
      body: 'Enter this code in Pressay to verify your identity. It expires in {ttlMinutes} minutes.',
    },
    'zh-CN': {
      subject: '{code} 是你的 Pressay 验证码',
      heading: '验证身份',
      body: '在 Pressay 输入以下验证码以验证身份，{ttlMinutes} 分钟内有效。',
    },
    'zh-TW': {
      subject: '{code} 是你的 Pressay 驗證碼',
      heading: '驗證身分',
      body: '在 Pressay 輸入以下驗證碼以驗證身分，{ttlMinutes} 分鐘內有效。',
    },
  },
  login: {
    'en-US': {
      subject: 'Use {code} to sign in to Pressay',
      heading: 'Sign in to Pressay',
      body: 'Enter this code to sign in. It expires in {ttlMinutes} minutes.',
    },
    'zh-CN': {
      subject: '{code} 是你的 Pressay 登录验证码',
      heading: '登录 Pressay',
      body: '输入以下验证码完成登录，{ttlMinutes} 分钟内有效。',
    },
    'zh-TW': {
      subject: '{code} 是你的 Pressay 登入驗證碼',
      heading: '登入 Pressay',
      body: '輸入以下驗證碼完成登入，{ttlMinutes} 分鐘內有效。',
    },
  },
  delete_account: {
    'en-US': {
      subject: '{code} is your Pressay account deletion verification code',
      heading: 'Verify your identity to delete your Pressay account',
      body: 'This code expires in {ttlMinutes} minutes. Entering it verifies your identity. You still need to confirm deletion in Pressay.',
    },
    'zh-CN': {
      subject: '{code} 是你删除 Pressay 账户的验证码',
      heading: '删除 Pressay 账户前验证身份',
      body: '验证码在 {ttlMinutes} 分钟内有效。输入验证码只会验证身份，仍需在 Pressay 中确认删除账户。',
    },
    'zh-TW': {
      subject: '{code} 是你刪除 Pressay 帳戶的驗證碼',
      heading: '刪除 Pressay 帳戶前驗證身分',
      body: '驗證碼在 {ttlMinutes} 分鐘內有效。輸入驗證碼只會驗證身分，仍需在 Pressay 中確認刪除帳戶。',
    },
  },
} satisfies Record<
  EmailOtpPurpose | 'neutral',
  Record<DisplayLocale, Pick<OtpEmailCopy, 'subject' | 'heading' | 'body'>>
>;

export function otpEmailTemplate(locale: DisplayLocale, purpose?: DeliveryTemplate) {
  // An in-flight job created by the previous release must replay the exact same
  // message under its original mail key, including the old English wording.
  if (purpose === 'legacy') {
    const copy = { ...OTP_EMAIL_COPY.login[locale], ...guidance[locale] };
    if (locale !== 'en-US') return copy;
    return {
      ...copy,
      subject: OTP_EMAIL_COPY.neutral['en-US'].subject,
      body: 'Enter this code to finish signing in. It expires in {ttlMinutes} minutes.',
      security:
        "If you didn't request this code, you can safely ignore this email. Never share this code with anyone; Pressay Support will never ask you for it.",
    };
  }
  return {
    ...OTP_EMAIL_COPY[purpose ?? 'neutral'][locale],
    ...guidance[locale],
  } satisfies OtpEmailCopy;
}

/**
 * BCP-47 tag for `<html lang>`.
 *
 * For traditional Chinese text, it is necessary to include the `Hant` character sub-label. The email client will then select the corresponding character encoding based on “lang”.
 * Writing only `zh-TW` may cause some clients to switch to simplified font. The value is consistent with the website's `localeTag()`.
 */
const HTML_LANG: Record<DisplayLocale, string> = {
  'en-US': 'en-US',
  'zh-CN': 'zh-CN',
  'zh-TW': 'zh-Hant-TW',
};

/** The email client uses Discord's light-colored sRGB projection. */
export const OTP_EMAIL_COLORS = {
  background: lightColors.background,
  surface: lightColors.surface,
  foreground: lightColors.foreground,
  muted: lightColors.muted,
  border: lightColors.border,
  default: lightColors.default,
} as const;

/** The placeholder only recognizes `{name}`. Names that are not provided are left as they are. Silent replacement with an empty string will result in missing parameters being passed through. */
function fillTemplate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, name: string) => values[name] ?? match);
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

export function renderOtpEmailContent(
  code: string,
  locale: DisplayLocale,
  ttlMinutes: number,
  purpose?: DeliveryTemplate,
): OtpEmailContent {
  const template = otpEmailTemplate(locale, purpose);
  const values = { code, ttlMinutes: String(ttlMinutes) };
  const copy: OtpEmailCopy = {
    subject: fillTemplate(template.subject, values),
    heading: fillTemplate(template.heading, values),
    body: fillTemplate(template.body, values),
    security: fillTemplate(template.security, values),
    help: fillTemplate(template.help, values),
  };

  const safeCode = escapeHtml(code);
  const color = OTP_EMAIL_COLORS;
  // Form alignment: HeroUI default theme: a surface card (rounded corners 24px, same as Card) below the background.
  // The verification code is placed in the default neutral padding block, and the security prompt is separated from the main text by a thin border, set to muted.
  // Embed the wordmark without a network request. Keep the product name readable when a client blocks images.
  const legacy = purpose === 'legacy';
  const head = legacy
    ? ''
    : `  <head>
    <meta name="color-scheme" content="light only">
    <style>.pressay-wordmark:not([src])::before { content: attr(alt); display: block; }</style>
  </head>
`;
  const wordmark = legacy
    ? `<div style="font-size:20px;font-weight:600;color:${color.foreground};letter-spacing:-0.3px;">Pressay</div>`
    : `<img class="pressay-wordmark" src="${OTP_WORDMARK_PNG}" alt="Pressay" width="123" height="27" style="display:block;border:0;font-size:20px;line-height:27px;font-weight:600;color:${color.foreground};">`;
  const html = `<!doctype html>
<html lang="${HTML_LANG[locale]}">
${head}  <body style="margin:0;padding:32px 16px;background:${color.background};font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:460px;margin:0 auto;background:${color.surface};border-radius:24px;padding:36px 32px;">
      <tr><td>
        ${wordmark}
        <h1 style="margin:24px 0 8px;font-size:22px;font-weight:600;color:${color.foreground};letter-spacing:-0.4px;">${escapeHtml(copy.heading)}</h1>
        <p style="margin:0 0 24px;font-size:15px;line-height:22px;color:${color.foreground};">${escapeHtml(copy.body)}</p>
        <div style="font-size:34px;font-weight:600;letter-spacing:10px;color:${color.foreground};background:${color.default};border-radius:12px;padding:18px 0;text-align:center;">${safeCode}</div>
        <p style="margin:24px 0 0;padding-top:20px;border-top:1px solid ${color.border};font-size:13px;line-height:20px;color:${color.muted};">${escapeHtml(copy.security)}</p>
        <p style="margin:8px 0 0;font-size:13px;line-height:20px;color:${color.muted};">${escapeHtml(copy.help)}</p>
      </td></tr>
    </table>
  </body>
</html>`;

  return {
    subject: copy.subject,
    html,
    text: `${copy.heading}\n\n${copy.body}\n\n${code}\n\n${copy.security}\n\n${copy.help}`,
  };
}

export async function sendOtpEmail(input: {
  challengeId: string;
  email: string;
  code: string;
  locale: DisplayLocale;
  ttlMinutes: number;
  purpose?: DeliveryTemplate | undefined;
}): Promise<void> {
  const env = getServerEnv();
  const content = renderOtpEmailContent(input.code, input.locale, input.ttlMinutes, input.purpose);

  const delivery = await sendUserVisibleMail(
    AUTH_EMAIL_OTP_OUTBOUND_CHANNEL.id,
    {
      idempotencyKey: input.challengeId,
      to: input.email,
      subject: content.subject,
      html: content.html,
      text: content.text,
      locale: input.locale,
    },
    {
      mailIdempotencyDatabaseUrl: env.mailIdempotencyDatabaseUrl,
    },
  );
  if (delivery.sink) {
    logServerEvent('warn', {
      eventName: 'auth.email_otp.delivery_skipped',
    });
    notifyLocalOtp(input.code, content.subject, env);
    return;
  }
  logServerEvent('info', {
    eventName: 'auth.email_otp.delivery_succeeded',
  });
}
