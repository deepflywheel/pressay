import type { Copy } from './locale-copy';

export const CONTACT_EMAIL = 'pressay@deepflywheel.com';
export const WECHAT_COMMUNITY_QR = '/community/pressay-wechat-qr.png';

export const CONTACT = {
  heading: { 'zh-CN': '联系我们', 'en-US': 'Contact us', 'zh-TW': '聯絡我們' },
  description: {
    'zh-CN': '了解 Pressay 与开发团队。产品问题、合作与反馈，欢迎通过电子邮件联系我们。',
    'en-US':
      'Get to know Pressay and the team behind it. Email us with product questions, partnership inquiries, or feedback.',
    'zh-TW': '認識 Pressay 與開發團隊。產品問題、合作與回饋，歡迎透過電子郵件聯絡我們。',
  },
  about: { 'zh-CN': '关于 Pressay', 'en-US': 'About Pressay', 'zh-TW': '關於 Pressay' },
  body: {
    'zh-CN':
      'Pressay 是一款隐私优先的 AI 语音输入法产品。我们相信，表达应该像思考一样自然，隐私应该是默认，而不是选项。Pressay 希望让你专注于想说什么，让技术安静地做好其余的事。',
    'en-US':
      'Pressay is a privacy-first AI voice input product. We believe expressing yourself should feel as natural as thinking, and privacy should be the default, not an option. Pressay lets you focus on what you want to say, while technology quietly takes care of the rest.',
    'zh-TW':
      'Pressay 是一款隱私優先的 AI 語音輸入法產品。我們相信，表達應該像思考一樣自然，隱私應該是預設，而不是選項。Pressay 希望讓你專注於想說什麼，讓技術安靜地做好其餘的事。',
  },
  byBefore: { 'zh-CN': '由', 'en-US': 'Developed and maintained by ', 'zh-TW': '由' },
  byAfter: { 'zh-CN': '开发和维护。', 'en-US': '.', 'zh-TW': '開發與維護。' },
  email: { 'zh-CN': '电子邮件', 'en-US': 'Email', 'zh-TW': '電子郵件' },
  hint: {
    'zh-CN': '产品问题、合作与反馈，欢迎来信。',
    'en-US': 'For product questions, partnership inquiries, or feedback, get in touch.',
    'zh-TW': '產品問題、合作與回饋，歡迎來信。',
  },
  community: {
    'zh-CN': '微信交流群',
    'en-US': 'WeChat community',
    'zh-TW': '微信交流群',
  },
  communityHint: {
    'zh-CN': '用微信扫码加入，交流使用体验、功能建议和开源部署。',
    'en-US': 'Scan with WeChat to share feedback, suggest features, and discuss self-hosting.',
    'zh-TW': '用微信掃碼加入，交流使用體驗、功能建議與開源部署。',
  },
  communityQrAlt: {
    'zh-CN': 'Pressay 微信交流群入群二维码',
    'en-US': 'QR code for the Pressay WeChat community',
    'zh-TW': 'Pressay 微信交流群入群 QR Code',
  },
} satisfies Record<string, Copy>;
