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
  intro: {
    'zh-CN': '欢迎来信，也可以在微信群或 Discord 里和我们聊聊。',
    'en-US': 'Email our team or join the conversation on Discord or WeChat.',
    'zh-TW': '歡迎來信，也可以在微信群或 Discord 裡和我們聊聊。',
  },
  body: {
    'zh-CN': 'Pressay 是一款注重隐私的 AI 语音输入法，帮你把说出的话整理成文字。',
    'en-US':
      'Pressay is a privacy-first voice typing app that turns speech into clear, edited text.',
    'zh-TW': 'Pressay 是一款重視隱私的 AI 語音輸入法，幫你把說出的話整理成文字。',
  },
  byBefore: { 'zh-CN': '由', 'en-US': 'Developed and maintained by ', 'zh-TW': '由' },
  byAfter: { 'zh-CN': '开发和维护。', 'en-US': '.', 'zh-TW': '開發與維護。' },
  email: { 'zh-CN': '电子邮件', 'en-US': 'Email', 'zh-TW': '電子郵件' },
  hint: {
    'zh-CN': '遇到问题、有建议或想洽谈合作，请发邮件。',
    'en-US': 'Ask a question, send feedback, or discuss a partnership.',
    'zh-TW': '遇到問題、有建議或想洽談合作，請寄信給我們。',
  },
  discord: { 'zh-CN': 'Discord 社区', 'en-US': 'Discord community', 'zh-TW': 'Discord 社群' },
  join: { 'zh-CN': '加入 Discord', 'en-US': 'Join Discord', 'zh-TW': '加入 Discord' },
  copy: { 'zh-CN': '复制二维码', 'en-US': 'Copy QR code', 'zh-TW': '複製 QR Code' },
  copied: { 'zh-CN': '已复制', 'en-US': 'Copied', 'zh-TW': '已複製' },
  failed: {
    'zh-CN': '复制失败，请右键保存图片',
    'en-US': 'Right-click to save instead',
    'zh-TW': '複製失敗，請按右鍵儲存圖片',
  },
  save: { 'zh-CN': '下载二维码', 'en-US': 'Download QR code', 'zh-TW': '下載 QR Code' },
  show: { 'zh-CN': '查看入群二维码', 'en-US': 'Show QR code', 'zh-TW': '查看入群 QR Code' },
  guide: {
    'zh-CN': '长按保存图片，再打开微信「扫一扫」，从相册选择二维码。',
    'en-US':
      'Touch and hold to save the image. In WeChat, open Scan and select it from your photos.',
    'zh-TW': '長按儲存圖片，再開啟微信「掃一掃」，從相簿選取 QR Code。',
  },
  community: {
    'zh-CN': '微信交流群',
    'en-US': 'WeChat community',
    'zh-TW': '微信交流群',
  },
  communityHint: {
    'zh-CN': '用微信扫码入群，分享使用技巧、提出功能建议或讨论开源部署。',
    'en-US': 'Scan with WeChat to share feedback, suggest features, and discuss self-hosting.',
    'zh-TW': '用微信掃碼入群，分享使用技巧、提出功能建議或討論開源部署。',
  },
  communityQrAlt: {
    'zh-CN': 'Pressay 微信交流群入群二维码',
    'en-US': 'QR code for the Pressay WeChat community',
    'zh-TW': 'Pressay 微信交流群入群 QR Code',
  },
} satisfies Record<string, Copy>;
