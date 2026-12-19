import type { Copy } from './locale-copy';

export const BILLING_COPY = {
  subscribe: {
    'en-US': 'Choose your Pro subscription',
    'zh-CN': '选择 Pro 订阅',
    'zh-TW': '選擇 Pro 訂閱',
  },
  billing: { 'en-US': 'Billing & subscription', 'zh-CN': '账单与订阅', 'zh-TW': '帳單與訂閱' },
  returnTitle: { 'en-US': 'Payment confirmation', 'zh-CN': '付款确认', 'zh-TW': '付款確認' },
  awaitingPayment: { 'en-US': 'Payment is not complete', 'zh-CN': '等待付款', 'zh-TW': '等待付款' },
  checkingPayment: {
    'en-US': 'Checking payment',
    'zh-CN': '正在核对付款',
    'zh-TW': '正在核對付款',
  },
  chooseAgain: {
    'en-US': 'Go to Billing & subscription to choose a plan again.',
    'zh-CN': '请返回「账单与订阅」重新选择订阅周期。',
    'zh-TW': '請返回「帳單與訂閱」重新選擇訂閱週期。',
  },
  paymentAdjusted: { 'en-US': 'Payment adjusted', 'zh-CN': '付款已调整', 'zh-TW': '付款已調整' },
  orderUnavailable: {
    'en-US': 'Check your order',
    'zh-CN': '请核对订单',
    'zh-TW': '請核對訂單',
  },
  checkFailed: {
    'en-US': 'Unable to confirm payment',
    'zh-CN': '暂时无法确认付款',
    'zh-TW': '暫時無法確認付款',
  },
  paymentSuccess: { 'en-US': 'Payment successful', 'zh-CN': '支付成功', 'zh-TW': '付款成功' },
  upgradedMonthly: {
    'en-US': "You've been upgraded to Pressay Pro · Monthly",
    'zh-CN': '你已升级为 Pressay Pro · 月付',
    'zh-TW': '你已升級為 Pressay Pro · 月付',
  },
  upgradedYearly: {
    'en-US': "You've been upgraded to Pressay Pro · Yearly",
    'zh-CN': '你已升级为 Pressay Pro · 年付',
    'zh-TW': '你已升級為 Pressay Pro · 年付',
  },
  returnMobile: {
    'en-US': 'Return to Pressay on your Android device to refresh your access.',
    'zh-CN': '切回 Android 上的 Pressay 即可刷新权益。',
    'zh-TW': '切回 Android 上的 Pressay 即可更新權益。',
  },
  purchaseConflict: {
    'en-US':
      'You have overlapping subscriptions. Manage each source separately; access does not add up.',
    'zh-CN': '你有重复订阅，请分别管理各购买来源；权益不会叠加。',
    'zh-TW': '你有重複訂閱，請分別管理各購買來源；權益不會疊加。',
  },
  openDesktop: {
    'en-US': 'Open the desktop app',
    'zh-CN': '打开桌面应用',
    'zh-TW': '開啟桌面應用程式',
  },
  close: { 'en-US': 'Close', 'zh-CN': '关闭', 'zh-TW': '關閉' },
  account: { 'en-US': 'Purchasing account', 'zh-CN': '购买账户', 'zh-TW': '購買帳戶' },
  changeAccount: { 'en-US': 'Use another account', 'zh-CN': '更换账户', 'zh-TW': '更換帳戶' },
  accountHelp: {
    'en-US': 'Check this email matches the account you use in Pressay.',
    'zh-CN': '请确认此邮箱与你在 Pressay 中使用的账户一致。',
    'zh-TW': '請確認此信箱與你在 Pressay 中使用的帳戶一致。',
  },
  month: { 'en-US': 'Monthly', 'zh-CN': '按月订阅', 'zh-TW': '按月訂閱' },
  year: { 'en-US': 'Annually', 'zh-CN': '按年订阅', 'zh-TW': '按年訂閱' },
  perMonth: { 'en-US': '/ month', 'zh-CN': '/ 月', 'zh-TW': '/ 月' },
  saving: { 'en-US': 'Save {percent}%', 'zh-CN': '优惠 {percent}%', 'zh-TW': '優惠 {percent}%' },
  billedTotal: {
    'en-US': 'Billed as one payment of {price}',
    'zh-CN': '每次收取 {price}',
    'zh-TW': '每次收取 {price}',
  },
  plusTax: { 'en-US': ' + applicable tax', 'zh-CN': '，另加适用税费', 'zh-TW': '，另加適用稅費' },
  taxNotice: {
    'en-US': 'Applicable taxes are calculated at checkout.',
    'zh-CN': '适用税费将在结账时计算。',
    'zh-TW': '適用稅費將在結帳時計算。',
  },
  continue: { 'en-US': 'Continue to payment', 'zh-CN': '继续支付', 'zh-TW': '繼續付款' },
  renewalNotice: {
    'en-US':
      'Automatically renews at the selected interval. Cancel in Billing & subscription before your next renewal.',
    'zh-CN': '按所选周期自动续订。可在下次续订前前往「账单与订阅」取消。',
    'zh-TW': '依所選週期自動續訂。可在下次續訂前前往「帳單與訂閱」取消。',
  },
  consent: {
    'en-US': 'I confirm the purchasing account and agree to the {terms} and {refund}.',
    'zh-CN': '我确认购买账户并同意{terms}和{refund}。',
    'zh-TW': '我確認購買帳戶並同意{terms}與{refund}。',
  },
  terms: { 'en-US': 'terms', 'zh-CN': '服务条款', 'zh-TW': '服務條款' },
  refund: { 'en-US': 'refund policy', 'zh-CN': '退款政策', 'zh-TW': '退款政策' },
  deletion: {
    'en-US':
      'Deleting your account immediately ends service without an automatic {refund}. Cancel Apple or Google Play subscriptions in the original store to stop future charges.',
    'zh-CN':
      '删除账户将立即结束服务，不会自动{refund}。Apple 或 Google Play 订阅须在原商店取消，否则可能继续扣款。',
    'zh-TW':
      '刪除帳戶將立即結束服務，不會自動{refund}。Apple 或 Google Play 訂閱須在原商店取消，否則可能繼續扣款。',
  },
  payment: { 'en-US': 'Payment', 'zh-CN': '付款', 'zh-TW': '付款' },
  currentPlan: { 'en-US': 'Current plan', 'zh-CN': '当前方案', 'zh-TW': '目前方案' },
  pendingOrder: {
    'en-US': 'Your payment is awaiting confirmation.',
    'zh-CN': '有一笔付款待确认。',
    'zh-TW': '有一筆付款待確認。',
  },
  portalHelp: {
    'en-US': 'Manage automatic renewal in Stripe.',
    'zh-CN': '前往 Stripe 管理自动续订。',
    'zh-TW': '前往 Stripe 管理自動續訂。',
  },
  portalProcessing: {
    'en-US': 'Your subscription is being processed.',
    'zh-CN': '订阅处理中',
    'zh-TW': '訂閱處理中',
  },
  portalPaymentDue: {
    'en-US': 'Payment is due. Check your payment method in Stripe.',
    'zh-CN': '扣款未成功，请前往 Stripe 检查付款方式。',
    'zh-TW': '扣款未成功，請前往 Stripe 檢查付款方式。',
  },
  portalHistory: {
    'en-US': 'Your website subscription has ended.',
    'zh-CN': '官网订阅已结束',
    'zh-TW': '官網訂閱已結束',
  },
  noReceipts: {
    'en-US': 'No website receipts to display.',
    'zh-CN': '暂无可查看的官网收据',
    'zh-TW': '尚無可查看的官網收據',
  },
  receiptHelp: {
    'en-US': 'View your payment history in Stripe.',
    'zh-CN': '前往 Stripe 查看付款记录。',
    'zh-TW': '前往 Stripe 查看付款紀錄。',
  },
  receipt: { 'en-US': 'View receipts', 'zh-CN': '查看收据', 'zh-TW': '查看收據' },
  subscriptionHeading: { 'en-US': 'Subscription', 'zh-CN': '订阅', 'zh-TW': '訂閱' },
  subscription: { 'en-US': 'Manage subscription', 'zh-CN': '管理订阅', 'zh-TW': '管理訂閱' },
  refundVerb: { 'en-US': 'refund', 'zh-CN': '退款', 'zh-TW': '退款' },
  signOut: { 'en-US': 'Sign out', 'zh-CN': '登出', 'zh-TW': '登出' },
  signOutHelp: {
    'en-US': 'Sign out of this browser?',
    'zh-CN': '要从此浏览器登出吗？',
    'zh-TW': '要從此瀏覽器登出嗎？',
  },
  deleteAccount: { 'en-US': 'Delete account', 'zh-CN': '删除账户', 'zh-TW': '刪除帳戶' },
  deleteHelp: {
    'en-US':
      'Permanently delete your account? This ends service immediately, without an automatic refund. Store subscriptions may continue charging until cancelled in Apple or Google Play. This cannot be undone.',
    'zh-CN':
      '永久删除账户？此操作会立即结束服务，不会自动退款，且无法撤销。Apple 或 Google Play 订阅仍须在原商店取消。',
    'zh-TW':
      '永久刪除帳戶？此操作會立即結束服務，不會自動退款，且無法復原。Apple 或 Google Play 訂閱仍須在原商店取消。',
  },
  confirmEmail: {
    'en-US': 'Enter your account email to continue',
    'zh-CN': '输入账户邮箱以继续',
    'zh-TW': '輸入帳戶信箱以繼續',
  },
  sendCode: { 'en-US': 'Send verification code', 'zh-CN': '发送验证码', 'zh-TW': '傳送驗證碼' },
  code: { 'en-US': 'Verification code', 'zh-CN': '验证码', 'zh-TW': '驗證碼' },
  codeSent: {
    'en-US': 'Enter the six-digit code sent to your email.',
    'zh-CN': '输入发送至邮箱的六位验证码。',
    'zh-TW': '輸入傳送至信箱的六位驗證碼。',
  },
  deleteFailed: {
    'en-US': 'Unable to delete your account. Check the code or retry.',
    'zh-CN': '未能删除账户，请检查验证码或重试。',
    'zh-TW': '未能刪除帳戶，請檢查驗證碼或重試。',
  },
  dismiss: { 'en-US': 'Cancel', 'zh-CN': '取消', 'zh-TW': '取消' },
  loading: { 'en-US': 'Loading…', 'zh-CN': '正在载入…', 'zh-TW': '正在載入…' },
  preparing: { 'en-US': 'Preparing payment…', 'zh-CN': '正在准备支付…', 'zh-TW': '正在準備付款…' },
  paymentIncomplete: {
    'en-US': 'Continue with your original order without choosing a plan again.',
    'zh-CN': '可以继续支付原订单，无需重新选择订阅。',
    'zh-TW': '可以繼續支付原訂單，無需重新選擇訂閱。',
  },
  pending: {
    'en-US': 'You can check the result later in Billing & subscription.',
    'zh-CN': '你可以稍后在「账单与订阅」查看结果。',
    'zh-TW': '你可以稍後在「帳單與訂閱」查看結果。',
  },
  paid: {
    'en-US': 'Payment received. Pro is ready.',
    'zh-CN': '已收到付款，Pro 已开通。',
    'zh-TW': '已收到付款，Pro 已開通。',
  },
  expired: {
    'en-US': 'This payment link has expired',
    'zh-CN': '付款链接已过期',
    'zh-TW': '付款連結已過期',
  },
  adjusted: {
    'en-US': 'Check your current access in Billing & subscription.',
    'zh-CN': '请在「账单与订阅」查看当前权益。',
    'zh-TW': '請在「帳單與訂閱」查看目前權益。',
  },
  failed: {
    'en-US': 'Unable to load the latest result. Please retry.',
    'zh-CN': '未能获取最新结果，请重试。',
    'zh-TW': '未能取得最新結果，請重試。',
  },
  conflict: {
    'en-US': 'The offer or subscription changed. Review the updated details and confirm again.',
    'zh-CN': '报价或订阅已变化，请查看最新信息后重新确认。',
    'zh-TW': '報價或訂閱已變更，請查看最新資訊後重新確認。',
  },
  alreadyPro: {
    'en-US': 'This account already has Pressay Pro.',
    'zh-CN': '当前账户已开通 Pressay Pro。',
    'zh-TW': '目前帳戶已開通 Pressay Pro。',
  },
  unavailable: {
    'en-US': 'New purchases are currently unavailable. Your paid access is unchanged.',
    'zh-CN': '当前暂不开放新购，已付权益不受影响。',
    'zh-TW': '目前暫不開放新購，已付權益不受影響。',
  },
  unsupported: {
    'en-US': 'Subscriptions are only available in Global.',
    'zh-CN': '订阅仅在 Global 开放。',
    'zh-TW': '訂閱僅在 Global 開放。',
  },
  inaccessible: {
    'en-US': 'This order is unavailable for the current account.',
    'zh-CN': '当前账户无法访问此订单。',
    'zh-TW': '目前帳戶無法存取此訂單。',
  },
  refresh: { 'en-US': 'Refresh status', 'zh-CN': '刷新状态', 'zh-TW': '重新整理狀態' },
  storeSubscription: {
    'en-US': 'Pressay Pro · {store}. Manage billing in the original store.',
    'zh-CN': 'Pressay Pro · {store}。请在原购买商店管理账单。',
    'zh-TW': 'Pressay Pro · {store}。請在原購買商店管理帳單。',
  },
  noSubscription: {
    'en-US': 'No website subscription',
    'zh-CN': '暂无官网订阅',
    'zh-TW': '尚無官網訂閱',
  },
  paidThrough: {
    'en-US': 'Paid access through',
    'zh-CN': '已付权益有效至',
    'zh-TW': '已付權益有效至',
  },
} satisfies Record<string, Copy>;
export type BillingCopy = { [K in keyof typeof BILLING_COPY]: string };
