import { ENTERPRISE_COPY } from './enterprise';
import { FREE_BACKUP_EXPLANATION, REALTIME_QUOTA_EXPLANATION } from './free-allowance';
import type { Copy } from './locale-copy';

/**
 * All user-visible text on the pricing page.
 *
 * The two constraints of organizational structure were imposed by the accidents of the old structure.
 *
 * Each entry should be structured as "one id + a set of `Copy` fields", rather than "three arrays for each of the three languages".
 *    In the old version, the simplified Chinese version had a "Coming Soon" logo and a year-to-date conversion row, while the English-French version did not have these, as they are present on both sides.
 *    Arrays of mutually inconvertible literal quantities; no error will occur if one element is missing. After converting to a parallel list by id, the absence of a language is a type issue.
 *    Error: One entry is missing for the three languages simultaneously—no "three languages discussing the same thing" will occur again.
 *
 * 2. Do not write any literals for the amount. The only factual source for the transaction offer is the Billing Catalog API; only relevant information is included in the text.
 *    `{price}` / `{yearly}` / `{perMonth}` placeholders, to be filled in by the rendering layer. Only one price should be changed at a time.
 */

/** Placeholder filling. The keys that appear in the template are shared among the three languages; if one is missing, the three language versions will differ. */
export function interpolate(template: string, values: Readonly<Record<string, string>>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match);
}

export const PRICING_META: { title: Copy; description: Copy } = {
  title: {
    'zh-CN': '定价 — Pressay',
    'en-US': 'Pricing — Pressay',
    'zh-TW': '定價 — Pressay',
  },
  // Three columns on the first screen, the Pro cycle price is read from the Catalog API.
  description: {
    'zh-CN': '了解 Pressay Free 和 Pro 套餐，或联系销售了解 Enterprise。',
    'en-US': 'Compare Pressay Free and Pro, or contact sales about Enterprise.',
    'zh-TW': '了解 Pressay Free 和 Pro 方案，或聯絡銷售了解 Enterprise。',
  },
};

/**
 * Page header is divided into two sections: lead / tail.
 * "Save 1 day per week" has not been tested in practice, but it is officially built as part of the product decision.
 * The `inline-block` on the tail makes it wrap around on a narrow screen instead of breaking in the middle.
 */
export const PRICING_HERO: { titleLead: Copy; tail: Copy } = {
  titleLead: {
    'zh-CN': '升级到 Pro，',
    'en-US': 'Upgrade to Pro, ',
    'zh-TW': '升級到 Pro，',
  },
  tail: {
    'zh-CN': '每周节省 1 天',
    'en-US': 'save a day every week',
    'zh-TW': '每週節省 1 天',
  },
};

export const PRICING_PRICE = {
  yearly: {
    'en-US': '/ month, billed yearly',
    'zh-CN': '/ 月，按年计费',
    'zh-TW': '/ 月，按年計費',
  },
  monthly: {
    'en-US': 'when billed monthly',
    'zh-CN': '按月计费时',
    'zh-TW': '按月計費時',
  },
  enterprise: ENTERPRISE_COPY.price,
  enterpriseDetail: ENTERPRISE_COPY.priceNote,
  unavailable: {
    'en-US': 'Pricing is temporarily unavailable.',
    'zh-CN': '价格暂时无法载入。',
    'zh-TW': '價格暫時無法載入。',
  },
} satisfies Record<string, Copy>;

export interface PricingFeature {
  id: string;
  label: Copy;
}

/**
 * Free Card Capability List: The items follow the authorized product copywriting and order.
 * Features not included in this product (not specified, personalized style, application-specific tone).
 * The difference between the number of characters and real-time processing is presented in the quota description for Free and the benefits section for Pro.
 * "Support for more than 100 languages" is a product claim.
 */
export const FREE_FEATURES: readonly PricingFeature[] = [
  {
    id: 'unlimited-words',
    label: { 'zh-CN': '无限字数', 'en-US': 'Unlimited words', 'zh-TW': '無限字數' },
  },
  {
    id: 'clear-writing',
    label: {
      'zh-CN': '混乱思绪 → 清晰表达',
      'en-US': 'Messy thoughts → Clear writing',
      'zh-TW': '混亂思緒 → 清晰表達',
    },
  },
  {
    id: 'dictation-mode',
    label: {
      'zh-CN': '口述模式',
      'en-US': 'Dictation mode',
      'zh-TW': '口述模式',
    },
  },
  {
    id: 'translate',
    label: {
      'zh-CN': '翻译模式',
      'en-US': 'Translation mode',
      'zh-TW': '翻譯模式',
    },
  },
  {
    id: 'instruction-mode',
    label: {
      'zh-CN': '指令模式',
      'en-US': 'Command Mode',
      'zh-TW': '指令模式',
    },
  },
  {
    id: 'dictionary',
    label: {
      'zh-CN': '个人词典',
      'en-US': 'Personal dictionary',
      'zh-TW': '個人詞典',
    },
  },
  {
    id: 'languages',
    label: {
      'zh-CN': '支持 100 多种语言',
      'en-US': 'Support for 100+ languages',
      'zh-TW': '支援 100 多種語言',
    },
  },
  {
    id: 'whisper-mode',
    label: {
      'zh-CN': '低语模式',
      'en-US': 'Whisper mode',
      'zh-TW': '低語模式',
    },
  },
  {
    id: 'privacy-protection',
    label: {
      'zh-CN': '隐私保护',
      'en-US': 'Privacy protection',
      'zh-TW': '隱私保護',
    },
  },
];

export const ENTERPRISE_FEATURES_HEADING: Copy = ENTERPRISE_COPY.lead;

export const ENTERPRISE_FEATURES: readonly PricingFeature[] = [
  'team',
  'procurement',
  'deployment',
].map((id, index) => ({
  id,
  label: {
    'zh-CN': ENTERPRISE_COPY.features['zh-CN'][index]!,
    'zh-TW': ENTERPRISE_COPY.features['zh-TW'][index]!,
    'en-US': ENTERPRISE_COPY.features['en-US'][index]!,
  },
}));

export const PRO_FEATURES_HEADING: Copy = {
  'zh-CN': '免费版的所有功能，外加：',
  'en-US': 'Everything in Free, plus:',
  'zh-TW': '免費版的所有功能，外加：',
};

export const PRO_FEATURES: readonly PricingFeature[] = [
  {
    id: 'unlimited-realtime',
    label: {
      'zh-CN': '不限量实时处理',
      'en-US': 'Unlimited real-time processing',
      'zh-TW': '不限量即時處理',
    },
  },
  {
    id: 'enhanced-accuracy',
    label: {
      'zh-CN': '更高的语音识别准确率',
      'en-US': 'Higher speech recognition accuracy',
      'zh-TW': '更高的語音辨識準確率',
    },
  },
  {
    id: 'peak-priority',
    label: {
      'zh-CN': '高峰时段优先处理',
      'en-US': 'Priority processing at peak times',
      'zh-TW': '尖峰時段優先處理',
    },
  },
];

export interface PricingPlan {
  id: 'free' | 'pro' | 'enterprise';
  /** The scheme name is a code name, with the same form in three languages. */
  name: string;
  audience: Copy;
  cta: Copy;
  /** Only Free has: When logged in, the option is automatically changed to "Your Current Plan", which cannot be selected. */
  ctaCurrent?: Copy;
  /** Only Pro has: pills next to the plan name. */
  badge?: Copy;
}

export const PRICING_PLANS: readonly PricingPlan[] = [
  {
    id: 'free',
    name: 'Free',
    audience: {
      'zh-CN': '适合初学者',
      'en-US': 'For beginners',
      'zh-TW': '適合初學者',
    },
    cta: {
      'zh-CN': '创建账户',
      'en-US': 'Create account',
      'zh-TW': '建立帳戶',
    },
    ctaCurrent: {
      'zh-CN': '你当前的计划',
      'en-US': 'Your current plan',
      'zh-TW': '你目前的方案',
    },
  },
  {
    id: 'pro',
    name: 'Pro',
    audience: {
      'zh-CN': '适用于高级用户',
      'en-US': 'For power users',
      'zh-TW': '適用於進階使用者',
    },
    // Select Pro to only access the cycle page, without creating an order.
    cta: {
      'zh-CN': '选择 Pro',
      'en-US': 'Choose Pro',
      'zh-TW': '選擇 Pro',
    },
    badge: {
      'zh-CN': '最受欢迎',
      'en-US': 'Most popular',
      'zh-TW': '最受歡迎',
    },
  },
  {
    id: 'enterprise',
    name: 'Enterprise',
    audience: ENTERPRISE_COPY.audience,
    cta: { 'en-US': 'Contact sales', 'zh-CN': '联系销售', 'zh-TW': '聯絡銷售' },
  },
];

export const REALTIME_QUOTA_INFO: Copy = {
  'zh-CN': '了解免费版额度',
  'en-US': 'About the Free quota',
  'zh-TW': '了解免費版額度',
};

export const PRICING_FAQ_HEADING: Copy = {
  'zh-CN': '常见问题',
  'en-US': 'Frequently asked questions',
  'zh-TW': '常見問題',
};

export interface PricingFaq {
  id: string;
  question: Copy;
  answer: Copy;
}

export const PRICING_FAQS: readonly PricingFaq[] = [
  {
    id: 'difference',
    question: {
      'zh-CN': 'Free 和 Pro 有什么区别？',
      'en-US': 'What is the difference between Free and Pro?',
      'zh-TW': 'Free 和 Pro 有什麼差別？',
    },
    answer: {
      'zh-CN': `Free 和 Pro 都可不限字数口述。Free ${REALTIME_QUOTA_EXPLANATION['zh-CN']}Pro 提供不限量实时处理、更高的语音识别准确率和高峰时段优先处理。两档均支持直写、指令模式、翻译和个人词典。`,
      'en-US': `Both plans include unlimited dictation, direct insertion, Command Mode, translation, and a personal dictionary. ${REALTIME_QUOTA_EXPLANATION['en-US']} Pro adds unlimited real-time processing, higher speech recognition accuracy, and priority processing at peak times.`,
      'zh-TW': `Free 和 Pro 都可不限字數口述。Free ${REALTIME_QUOTA_EXPLANATION['zh-TW']}Pro 提供不限量即時處理、更高的語音辨識準確率和尖峰時段優先處理。兩個方案均支援直寫、指令模式、翻譯和個人詞典。`,
    },
  },
  {
    id: 'allowance-backup',
    question: {
      'zh-CN': '额度用完后会怎样？',
      'en-US': 'What happens after I use up my quota?',
      'zh-TW': '額度用完後會怎樣？',
    },
    answer: FREE_BACKUP_EXPLANATION,
  },
  {
    id: 'allowance-reset',
    question: {
      'zh-CN': '额度什么时候重置？',
      'en-US': 'When does the quota reset?',
      'zh-TW': '額度何時重設？',
    },
    answer: {
      'zh-CN': 'Free 的额度于每周一 UTC 00:00 重置。用完后仍可继续口述。',
      'en-US':
        'The Free quota resets every Monday at 00:00 UTC. You can keep dictating after using it up.',
      'zh-TW': 'Free 的額度於每週一 UTC 00:00 重設。用完後仍可繼續口述。',
    },
  },
  {
    id: 'subscription-management',
    question: {
      'en-US': 'How do renewal and cancellation work?',
      'zh-CN': '如何续订和取消？',
      'zh-TW': '如何續訂與取消？',
    },
    answer: {
      'en-US':
        'Website purchases of Pro renew automatically each month or year through Stripe. Apple and Google Play purchases use their respective stores and local prices. Manage renewal in Billing & subscription. Period changes and cancellations take effect at the end of the current paid period. See the refund policy for refunds required by law.',
      'zh-CN':
        '官网购买的 Pro 通过 Stripe 按月或按年自动续订，Apple 与 Google Play 内购使用对应商店及当地价格。在“账单与订阅”中管理，周期切换和取消均在当前已付服务期结束时生效。依法退款的规则见退款政策。',
      'zh-TW':
        '官網購買的 Pro 透過 Stripe 按月或按年自動續訂，Apple 與 Google Play 內購使用對應商店及當地價格。在「帳單與訂閱」中管理，週期切換與取消均在目前已付服務期結束時生效。依法退款的規則見退款政策。',
    },
  },
];
