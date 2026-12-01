import type { SiteLocale } from '../lib/site-locale';

export const ENTERPRISE_COPY = {
  audience: {
    'zh-CN': '适合组织与团队',
    'en-US': 'For organizations and teams',
    'zh-TW': '適合組織與團隊',
  },
  price: { 'zh-CN': '定制定价', 'en-US': 'Custom pricing', 'zh-TW': '客製定價' },
  priceNote: {
    'zh-CN': '联系我们，讨论适合团队的方案。',
    'en-US': 'Let’s discuss the right plan for your team.',
    'zh-TW': '聯絡我們，討論適合團隊的方案。',
  },
  cta: { 'zh-CN': '联系销售', 'en-US': 'Contact sales', 'zh-TW': '聯絡銷售' },
  lead: {
    'zh-CN': '围绕团队需求，共同讨论：',
    'en-US': 'Let’s discuss your team’s needs:',
    'zh-TW': '圍繞團隊需求，共同討論：',
  },
  features: {
    'zh-CN': ['团队使用规模与场景', '企业采购与付款需求', '部署、安全与支持要求'],
    'en-US': [
      'Team size and workflows',
      'Procurement and payment requirements',
      'Deployment, security and support needs',
    ],
    'zh-TW': ['團隊使用規模與情境', '企業採購與付款需求', '部署、安全與支援要求'],
  },
  description: {
    'zh-CN': '告诉我们您的组织需求，我们将与您联系，讨论Pressay企业版方案。',
    'en-US':
      'Tell us about your organization. We’ll contact you to discuss a Pressay enterprise plan.',
    'zh-TW': '告訴我們您的組織需求，我們將與您聯絡，討論Pressay企業版方案。',
  },
  workEmail: { 'zh-CN': '工作邮箱', 'en-US': 'Work email', 'zh-TW': '工作電子郵件' },
  companyName: { 'zh-CN': '公司名称', 'en-US': 'Company name', 'zh-TW': '公司名稱' },
  companySize: { 'zh-CN': '公司规模', 'en-US': 'Company size', 'zh-TW': '公司規模' },
  expectedUsers: { 'zh-CN': '预计用户数', 'en-US': 'Expected users', 'zh-TW': '預計使用者數' },
  jobTitle: { 'zh-CN': '职位', 'en-US': 'Job title', 'zh-TW': '職位' },
  message: {
    'zh-CN': '更多信息（选填）',
    'en-US': 'Additional information (optional)',
    'zh-TW': '更多資訊（選填）',
  },
  select: { 'zh-CN': '请选择', 'en-US': 'Select an option', 'zh-TW': '請選擇' },
  submit: { 'zh-CN': '提交', 'en-US': 'Submit', 'zh-TW': '提交' },
  submitting: { 'zh-CN': '正在提交…', 'en-US': 'Submitting…', 'zh-TW': '正在提交…' },
  close: { 'zh-CN': '关闭', 'en-US': 'Close', 'zh-TW': '關閉' },
  privacy: {
    'zh-CN': '这些信息仅用于评估企业需求和联系您。',
    'en-US': 'We use this information only to assess your needs and contact you.',
    'zh-TW': '這些資訊僅用於評估企業需求和聯絡您。',
  },
  privacyLink: { 'zh-CN': '隐私政策', 'en-US': 'Privacy policy', 'zh-TW': '隱私權政策' },
  success: { 'zh-CN': '咨询已提交', 'en-US': 'Inquiry submitted', 'zh-TW': '諮詢已提交' },
  successBody: {
    'zh-CN': '我们将通过工作邮箱联系您。',
    'en-US': 'We’ll contact you at your work email.',
    'zh-TW': '我們將透過工作電子郵件聯絡您。',
  },
  error: {
    'zh-CN': '提交失败，您的信息已保留，请重试。',
    'en-US': 'Submission failed. Your information is preserved. Please try again.',
    'zh-TW': '提交失敗，您的資訊已保留，請重試。',
  },
  rateLimited: {
    'zh-CN': '提交过于频繁，请稍后重试。',
    'en-US': 'Too many submissions. Please try again later.',
    'zh-TW': '提交過於頻繁，請稍後重試。',
  },
  invalid: {
    'zh-CN': '请检查并填写所有必填项。',
    'en-US': 'Please check and complete all required fields.',
    'zh-TW': '請檢查並填寫所有必填項目。',
  },
} satisfies Record<string, Record<SiteLocale, string | readonly string[]>>;

export function enterpriseCopy(locale: SiteLocale) {
  return {
    audience: ENTERPRISE_COPY.audience[locale],
    price: ENTERPRISE_COPY.price[locale],
    priceNote: ENTERPRISE_COPY.priceNote[locale],
    cta: ENTERPRISE_COPY.cta[locale],
    lead: ENTERPRISE_COPY.lead[locale],
    features: ENTERPRISE_COPY.features[locale],
    description: ENTERPRISE_COPY.description[locale],
    workEmail: ENTERPRISE_COPY.workEmail[locale],
    companyName: ENTERPRISE_COPY.companyName[locale],
    companySize: ENTERPRISE_COPY.companySize[locale],
    expectedUsers: ENTERPRISE_COPY.expectedUsers[locale],
    jobTitle: ENTERPRISE_COPY.jobTitle[locale],
    message: ENTERPRISE_COPY.message[locale],
    select: ENTERPRISE_COPY.select[locale],
    submit: ENTERPRISE_COPY.submit[locale],
    submitting: ENTERPRISE_COPY.submitting[locale],
    close: ENTERPRISE_COPY.close[locale],
    privacy: ENTERPRISE_COPY.privacy[locale],
    privacyLink: ENTERPRISE_COPY.privacyLink[locale],
    success: ENTERPRISE_COPY.success[locale],
    successBody: ENTERPRISE_COPY.successBody[locale],
    error: ENTERPRISE_COPY.error[locale],
    rateLimited: ENTERPRISE_COPY.rateLimited[locale],
    invalid: ENTERPRISE_COPY.invalid[locale],
  };
}
