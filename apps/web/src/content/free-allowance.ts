import type { Copy } from './locale-copy';

const WEEKLY_WORDS = '5,000';

export const REALTIME_QUOTA_SUMMARY: Copy = {
  'zh-CN': `每周前 ${WEEKLY_WORDS} 字实时处理。额度用完后仍可继续口述。`,
  'en-US': `Real-time processing for the first ${WEEKLY_WORDS} words each week. Keep dictating after that.`,
  'zh-TW': `每週前 ${WEEKLY_WORDS} 字即時處理。額度用完後仍可繼續口述。`,
};

export const REALTIME_QUOTA_EXPLANATION: Copy = {
  'zh-CN': `每周有 ${WEEKLY_WORDS} 字额度。用完仍可继续使用，结果可能会慢一些。`,
  'en-US': `You get a weekly quota of ${WEEKLY_WORDS} words. You can keep using Pressay after that, though results may take longer.`,
  'zh-TW': `每週有 ${WEEKLY_WORDS} 字額度。用完仍可繼續使用，結果可能會慢一些。`,
};

export const FREE_BACKUP_EXPLANATION: Copy = {
  'zh-CN': '额度用完后，仍可继续口述、翻译和使用指令，结果可能会慢一些。',
  'en-US':
    'Once you use up your quota, you can keep using dictation, translation, and commands. Results may take longer.',
  'zh-TW': '額度用完後，仍可繼續口述、翻譯和使用指令，結果可能會慢一些。',
};

export const FREE_ALLOWANCE: Copy = {
  'zh-CN': `Free 无限字数。${REALTIME_QUOTA_EXPLANATION['zh-CN']}`,
  'en-US': `Free includes unlimited words. ${REALTIME_QUOTA_EXPLANATION['en-US']}`,
  'zh-TW': `Free 無限字數。${REALTIME_QUOTA_EXPLANATION['zh-TW']}`,
};
