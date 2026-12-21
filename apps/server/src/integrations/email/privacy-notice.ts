import { createHash } from 'node:crypto';
import type { DisplayLocale } from '@pressay/contracts';
import {
  PRIVACY_NOTICE_CHANNEL,
  sendUserVisibleMail,
} from '../../platform/user-visible-outbound.js';

// This service notice belongs to one revision. Do not reuse its copy for later policy changes.
export const DICTIONARY_NOTICE_VERSION = '2026-12-22';

const copy = {
  'en-US': {
    subject: 'Pressay privacy update: how your dictionary learns corrections',
    body: 'We clarified what happens when you edit dictated text. To identify a correction, Pressay may process the inserted text, nearby text before and after your edit (possibly the whole field if short), and available app information. Amazon Bedrock processes the text and available app name. Alibaba Cloud Model Studio may also process them if no valid result is available. You can delete learned entries in your dictionary. No action is required.',
    label: 'Read the updated privacy policy',
    path: 'en',
  },
  'zh-CN': {
    subject: 'Pressay 隐私政策更新说明｜词典如何学习纠正的词语',
    body: '本次更新说明了你修改口述文字后，Pressay 如何识别纠正的词语。为此，Pressay 可能处理刚写入的文字、修改前后附近的文字（短输入框可能包含全文）和可获取的应用信息。Amazon Bedrock 处理这些文字和可获取的应用名称。未获得有效结果时，阿里云百炼也可能处理这些内容。你可以在词典中删除学到的词条。本次更新无需你操作。',
    label: '查看更新后的隐私政策',
    path: 'zh-hans',
  },
  'zh-TW': {
    subject: 'Pressay 隱私權政策更新說明｜詞典如何學習修正的詞語',
    body: '本次更新說明了你修改口述文字後，Pressay 如何辨識修正的詞語。為此，Pressay 可能處理剛寫入的文字、修改前後附近的文字（短輸入框可能包含全文）及可取得的 App 資訊。Amazon Bedrock 處理這些文字及可取得的 App 名稱。未取得有效結果時，阿里雲百煉也可能處理這些內容。你可以在詞典中刪除學到的詞條。本次更新無需你操作。',
    label: '查看更新後的隱私權政策',
    path: 'zh-hant',
  },
} satisfies Record<DisplayLocale, { subject: string; body: string; label: string; path: string }>;

export function privacyNotice(locale: DisplayLocale) {
  const { subject, body, label, path } = copy[locale];
  const url = `https://pressay.ai/${path}/privacy/`;
  return {
    subject,
    text: `${DICTIONARY_NOTICE_VERSION}\n\n${body}\n\n${label}\n${url}`,
    html: `<html lang="${path}"><body><p>${DICTIONARY_NOTICE_VERSION}</p><p>${body}</p><p><a href="${url}">${label}</a></p></body></html>`,
  };
}

export async function sendPrivacyNotice(
  user: { id: string; email: string; locale: DisplayLocale },
  mailIdempotencyDatabaseUrl: string,
) {
  // A stable, campaign-specific UUID lets the mail transport deduplicate retries.
  const digest = createHash('sha256')
    .update(`privacy:${DICTIONARY_NOTICE_VERSION}:${user.id}`)
    .digest('hex');
  const idempotencyKey = `${digest.slice(0, 8)}-${digest.slice(8, 12)}-8${digest.slice(13, 16)}-a${digest.slice(17, 20)}-${digest.slice(20, 32)}`;
  const { sink } = await sendUserVisibleMail(
    PRIVACY_NOTICE_CHANNEL.id,
    {
      ...privacyNotice(user.locale),
      idempotencyKey,
      to: user.email,
      locale: user.locale,
    },
    { mailIdempotencyDatabaseUrl },
  );
  if (sink) throw new Error('A local sink cannot confirm delivery of a policy notice.');
}
