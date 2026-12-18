import type { Copy } from './locale-copy';

const copy = (zh: string, en: string, tw: string): Copy => ({
  'zh-CN': zh,
  'en-US': en,
  'zh-TW': tw,
});

export const HOME_EXAMPLES = {
  title: copy('语音输入示例', 'Voice typing examples', '語音輸入範例'),
  spoken: copy('你说', 'You say', '你說'),
  scenes: [
    {
      id: 'dictation',
      title: copy('回消息', 'Reply', '回訊息'),
      destination: copy('周末出游', 'Weekend plans', '週末出遊'),
      speech: copy(
        '我带帐篷，你记得，记得带睡袋。',
        'I’ll bring the tent. Can you grab, grab the sleeping bags?',
        '我帶帳篷，你記得，記得帶睡袋。',
      ),
      correction: copy('记得，', 'grab, ', '記得，'),
      result: copy(
        '我带帐篷，你记得带睡袋。',
        'I’ll bring the tent. Can you grab the sleeping bags?',
        '我帶帳篷，你記得帶睡袋。',
      ),
    },
    {
      id: 'commands',
      title: copy('写邮件', 'Write an email', '寫郵件'),
      destination: copy('新邮件', 'New email', '新郵件'),
      speech: copy(
        '给小林写封邮件，海报印五十张，不对，八十张。周五去取。',
        'Email Alex. Ask for 50, sorry, 80 posters. I’ll pick them up Friday.',
        '寫封信給小林，海報印五十張，不對，八十張。週五去拿。',
      ),
      correction: copy('五十张，不对，', '50, sorry, ', '五十張，不對，'),
      result: copy(
        '小林你好，\n\n海报麻烦印 80 张，我周五来取。\n\n谢谢！',
        'Hi Alex,\n\nCould you print 80 posters for me? I’ll pick them up on Friday.\n\nThanks!',
        '小林你好，\n\n海報麻煩印 80 張，我週五來拿。\n\n謝謝！',
      ),
    },
    {
      id: 'translation',
      title: copy('翻译', 'Translate', '翻譯'),
      destination: copy('英文译文', 'Chinese translation', '英文譯文'),
      speech: copy(
        '我可能会晚到十分钟，你们先点菜吧。',
        'I’m running about ten minutes late. Go ahead and order without me.',
        '我可能會晚到十分鐘，你們先點菜吧。',
      ),
    },
  ],
} as const;
