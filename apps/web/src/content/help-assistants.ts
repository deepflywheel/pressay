import type { Copy } from './locale-copy';

const copy = (zh: string, en: string, tw: string): Copy => ({
  'zh-CN': zh,
  'en-US': en,
  'zh-TW': tw,
});

export const HELP_ASSISTANTS = {
  ask: copy('询问', 'Ask', '詢問'),
  title: copy('向 AI 助手了解 Pressay', 'Ask about Pressay', '向 AI 助理瞭解 Pressay'),
  description: copy(
    '打开助手，询问 Pressay 的适用场景和限制。',
    'Open the assistant to ask where Pressay works best and what its limits are.',
    '開啟助理，詢問 Pressay 的適用情境和限制。',
  ),
  question: copy(
    '请根据 Pressay 官网 {homepage}，分析它适合哪些使用场景、有哪些限制，并问我几个问题，帮助判断它是否适合我。',
    'Based on the Pressay website at {homepage}, explain which use cases it suits and what its limitations are. Ask me a few questions to help me decide whether it is right for me.',
    '請根據 Pressay 官網 {homepage}，分析它適合哪些使用情境、有哪些限制，並問我幾個問題，幫助判斷它是否適合我。',
  ),
};
