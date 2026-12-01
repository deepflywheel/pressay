import { FREE_ALLOWANCE } from './free-allowance';
import type { Copy } from './locale-copy';
export const CLAIM_PRO_META = {
  title: {
    'en-US': 'Beta Pro has ended — Pressay',
    'zh-CN': '免费公测已结束 — Pressay',
    'zh-TW': '免費公測已結束 — Pressay',
  },
  description: {
    'en-US': 'Choose a Pro subscription or continue using Free.',
    'zh-CN': '选择 Pro 订阅或继续使用 Free。',
    'zh-TW': '選擇 Pro 訂閱或繼續使用 Free。',
  },
} satisfies Record<string, Copy>;
export const CLAIM_PRO = {
  closed: {
    'en-US': 'The free beta has ended',
    'zh-CN': '免费公测已结束',
    'zh-TW': '免費公測已結束',
  },
  closedBody: {
    'en-US': `Beta Pro claims and previously claimed beta access have ended. ${FREE_ALLOWANCE['en-US']}`,
    'zh-CN': `公测 Pro 已停止领取，已领取的公测权益也已结束。${FREE_ALLOWANCE['zh-CN']}`,
    'zh-TW': `公測 Pro 已停止領取，已領取的公測權益也已結束。${FREE_ALLOWANCE['zh-TW']}`,
  },
  back: { 'en-US': 'View Pro subscriptions', 'zh-CN': '查看 Pro 订阅', 'zh-TW': '查看 Pro 訂閱' },
  download: { 'en-US': 'Continue with Free', 'zh-CN': '继续使用 Free', 'zh-TW': '繼續使用 Free' },
} satisfies Record<string, Copy>;
