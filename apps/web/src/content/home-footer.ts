import type { Copy } from './locale-copy';

export const HOME_FOOTER = {
  description: {
    'zh-CN': '开源、隐私优先的语音输入法',
    'en-US': 'Open-source, privacy-first dictation',
    'zh-TW': '開源、隱私優先的語音輸入法',
  },
  open: { 'zh-CN': '开源', 'en-US': 'Open source', 'zh-TW': '開源' },
  repository: { 'zh-CN': 'GitHub 源码', 'en-US': 'GitHub', 'zh-TW': 'GitHub 原始碼' },
  architecture: { 'zh-CN': '语音处理架构', 'en-US': 'Architecture', 'zh-TW': '語音處理架構' },
  selfHost: { 'zh-CN': '自托管指南', 'en-US': 'Self-hosting', 'zh-TW': '自架指南' },
  top: { 'zh-CN': '返回顶部', 'en-US': 'Back to top', 'zh-TW': '回到頂端' },
} satisfies Record<string, Copy>;
