/** Fixed input and server-side results; acceptance exercises involve formal oral presentations, rewriting, and delivery of read-only results. */
export const onboardingExamples = [
  {
    id: 'fillers',
    mode: 'dictation',
    app: 'Slack',
    icon: 'slack',
    readOnly: false,
    title: '口述模式',
    spoken:
      '那个，咱们晨会能不能，呃，改到九点？就是……啊不对，九点我其实不太行，那个，还是改到九点半吧。',
    original: '',
    result: '咱们晨会改到九点半吧。',
  },
  {
    id: 'correction',
    mode: 'dictation',
    app: 'Gmail',
    icon: 'gmail',
    readOnly: false,
    title: '口述模式',
    spoken:
      '你好小明，跟你说一下我换新手机号码了，是 13800138000。谢谢，Jack。哦对，小明的小是春眠不觉晓的晓。',
    original: '',
    result: '你好晓明：\n\n我换手机号了，新号码是 13800138000。\n\n谢谢！\nJack',
  },
  {
    id: 'structure',
    mode: 'dictation',
    app: 'Apple Notes',
    icon: 'applenotes',
    readOnly: false,
    title: '口述模式',
    spoken:
      '周五出门前还有几件事，先提前网上值个机，然后收拾个大的托运行李箱，再把机场停车位订了。哦对，停车位得先订，那个便宜的车位老是一下就没了。哎，行李箱不用那么大，就去两晚，带个登机箱就够了。',
    original: '',
    result: '1. 预订机场停车位\n2. 网上值机\n3. 收拾登机箱，准备两晚的行李',
  },
  {
    id: 'translate',
    mode: 'translation',
    app: 'WhatsApp',
    icon: 'whatsapp',
    readOnly: false,
    title: '翻译模式',
    spoken: '这是产品信息，价格是 9 美元，尺寸是 30，我们提供免费退货。',
    original: '',
    result:
      'Here is the product information: the price is $9, the size is 30, and we offer free returns.',
  },
  {
    id: 'rewrite',
    mode: 'command',
    app: 'X (Twitter)',
    icon: 'x',
    readOnly: false,
    title: '指令模式',
    spoken: '改写成一条自信、有感染力的英文推文，加入表情符号和话题标签。',
    original: '最近开始用 Pressay 口述消息、邮件和文档，不用边想边打字，思路也不容易被打断了。',
    result:
      'My ideas move faster than I type. 🎙️ With Pressay, I dictate messages, emails, and docs without losing my train of thought. #Pressay #VoiceTyping',
  },
  {
    id: 'create',
    mode: 'command',
    app: 'Gmail',
    icon: 'gmail',
    readOnly: false,
    title: '指令模式',
    spoken: '帮我写一封简短的邮件，问对方明天下午是否方便同步项目进展。',
    original: '',
    result: '你好，明天下午方便同步一下项目进展吗？谢谢！',
  },
] as const;
