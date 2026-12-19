import { CONTACT_EMAIL } from './contact';
import type { Copy } from './locale-copy';
export const REFUND_TITLE: Copy = {
  'en-US': 'Refund policy',
  'zh-CN': '退款政策',
  'zh-TW': '退款政策',
};
export const REFUND_INTRO: Copy = {
  'en-US':
    'Except for the cases below or where required by applicable law, we do not offer a general no-questions-asked refund or automatically refund cancellations or unused time.',
  'zh-CN':
    '除下述情形及适用法律另有要求外，我们不提供常规无理由退款，也不因取消订阅或未使用时长自动退款。',
  'zh-TW':
    '除下述情形及適用法律另有要求外，我們不提供一般無理由退款，也不因取消訂閱或未使用時長自動退款。',
};

export const REFUND_SECTIONS = [
  {
    id: 'cancellation',
    heading: { 'zh-CN': '取消订阅', 'zh-TW': '取消訂閱', 'en-US': 'Cancelling a subscription' },
    body: {
      'en-US':
        'Cancelling a subscription does not automatically issue a refund or prorate unused time. Paid access continues until the current service period ends. Apple and Google Play purchases use the original store’s refund process; mandatory consumer rights remain protected.',
      'zh-CN':
        '取消订阅不会自动产生退款，也不按未使用时长折算。已付权益持续至当前服务期结束。Apple 与 Google Play 购买适用原商店退款流程，强制性消费者权利不受影响。',
      'zh-TW':
        '取消訂閱不會自動產生退款，也不按未使用時長折算。已付權益持續至目前服務期結束。Apple 與 Google Play 購買適用原商店退款流程，強制性消費者權利不受影響。',
    },
  },
  {
    id: 'early-termination-and-duplicate-charges',
    heading: {
      'zh-CN': '服务提前终止或重复扣款',
      'zh-TW': '服務提前終止或重複扣款',
      'en-US': 'Early termination or duplicate charges',
    },
    body: {
      'en-US': `If special circumstances or legal requirements cause us to stop providing service before the end of a prepaid fixed service period, please contact ${CONTACT_EMAIL}. We refund the prepaid amount for the unfulfilled portion. If we verify that the same amount due was charged more than once, we refund the duplicate charges.`,
      'zh-CN': `若因特殊情况或法律要求，我们在已付固定服务期结束前停止提供服务，请联系 ${CONTACT_EMAIL}。我们将退还预付但未履约部分的金额。若经核实，同一笔应付费用被重复扣款，我们将退还重复扣除的金额。`,
      'zh-TW': `若因特殊情況或法律要求，我們在已付固定服務期結束前停止提供服務，請聯絡 ${CONTACT_EMAIL}。我們將退還預付但未履約部分的金額。若經核實，同一筆應付費用被重複扣款，我們將退還重複扣除的金額。`,
    },
  },
  {
    id: 'account-deletion',
    heading: { 'zh-CN': '删除账户', 'zh-TW': '刪除帳戶', 'en-US': 'Deleting an account' },
    body: {
      'en-US':
        'Deleting an account immediately ends service without an automatic refund. Stripe renewal is stopped; cancel Apple and Google Play subscriptions in the original store to stop future charges.',
      'zh-CN':
        '删除账户将立即结束服务，不会自动退款。Stripe 续扣会停止；Apple 与 Google Play 订阅须在原商店取消，否则可能继续扣款。',
      'zh-TW':
        '刪除帳戶將立即結束服務，不會自動退款。Stripe 續扣會停止；Apple 與 Google Play 訂閱須在原商店取消，否則可能繼續扣款。',
    },
  },
] satisfies { id: string; heading: Copy; body: Copy }[];
