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
        '帮我写封邮件，婉拒周五的聚餐，语气轻松一点。',
        'Write a casual email declining the invitation to dinner on Friday.',
        '幫我寫封信，婉拒週五的聚餐，語氣輕鬆一點。',
      ),
      result: copy(
        '谢谢邀请！\n\n周五我就先不参加啦，祝大家吃得开心，下次再聚！\n\n回头见。',
        'Thanks for the invite!\n\nI can’t make it on Friday, but I hope you all have a great time.\n\nCatch you next time!',
        '謝謝邀請！\n\n週五我就先不參加啦，祝大家吃得開心，下次再約！\n\n回頭見。',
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
