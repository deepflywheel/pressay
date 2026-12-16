import { SEO_ENTITY } from '../lib/seo';
import type { Copy } from './locale-copy';

// Homepage 1.0’s shared content framework; corresponding to the product behavior “Homepage” section.
const copy = (zh: string, en: string, tw: string): Copy => ({
  'zh-CN': zh,
  'en-US': en,
  'zh-TW': tw,
});
const brand = copy(
  SEO_ENTITY.names['zh-hans'].name,
  SEO_ENTITY.names.en.name,
  SEO_ENTITY.names['zh-hant'].name,
);
const tagline = copy(
  SEO_ENTITY.tagline['zh-hans'],
  SEO_ENTITY.tagline.en,
  SEO_ENTITY.tagline['zh-hant'],
);

export const HOME_META = {
  title: copy(
    `${brand['zh-CN']} — AI 语音输入｜${tagline['zh-CN']}`,
    `${brand['en-US']} — AI Voice Dictation | ${tagline['en-US']}`,
    `${brand['zh-TW']} — AI 語音輸入｜${tagline['zh-TW']}`,
  ),
  description: copy(
    `${tagline['zh-CN']}用 ${brand['zh-CN']} AI 语音输入，新版桌面提供口述、翻译与指令模式，在常用应用里成文、译成目标语言，或按要求创作和改写。`,
    `${tagline['en-US']} — use ${brand['en-US']}’s AI voice dictation in your apps. On the new desktop app, dictate, translate speech, or give writing instructions with or without selected text.`,
    `${tagline['zh-TW']}用 ${brand['zh-TW']} AI 語音輸入，新版桌面提供口述、翻譯與指令模式，在常用 App 裡成文、譯成目標語言，或依要求創作和改寫。`,
  ),
};

export const HOME_HERO = {
  comingSoon: copy('即将推出', 'coming soon', '即將推出'),
  title: tagline,
  first: copy('按下说话，', 'Press, say,', '按下說話，'),
  second: copy('不必打字', 'don’t type', '不必打字'),
  lede: copy(
    '隐私为先的 AI 语音输入法，让表达更简单。你只管说，Pressay 帮你把想法写清楚。',
    'A privacy-first AI dictation app that makes it easier to express yourself. Just speak, and Pressay turns your thoughts into clear writing.',
    '隱私為先的 AI 語音輸入法，讓表達更簡單。你只管說，Pressay 幫你把想法寫清楚。',
  ),
};

// The figures promoted on the product decision-making platform, excluding those registered on honesty, are not actual product measurements.
export const HOME_CLAIMS = {
  speed: copy('速度比打字快 4 倍。', '4× faster than typing.', '速度比打字快 4 倍。'),
  typingWpm: 45,
  voiceWpm: 220,
  languages: copy('支持 100 多种语言', '100+ languages supported', '支援 100 多種語言'),
  saved: copy(
    'Pressay 帮你表达和写作，每周节省 1 天。',
    'Pressay helps you express yourself and write—saving you a day every week.',
    'Pressay 幫你表達和寫作，每週節省 1 天。',
  ),
};

const firstSentence = copy(
  '明天的会改到下午三点。',
  'Let’s meet at three tomorrow.',
  '明天的會議改到下午三點。',
);

export const HOME_DEMO = {
  typing: copy('键盘打字', 'Typing', '鍵盤打字'),
  voice: copy('Pressay 语音输入', 'Pressay dictation', 'Pressay 語音輸入'),
  wordsPerMinute: copy('词 / 分钟', 'words per minute', '詞 / 分鐘'),
  typingText: firstSentence,
  voiceText: copy(
    firstSentence['zh-CN'] +
      '我们在二楼会议室见，先过一遍新设计，再定上线时间。我会提前把设计稿发到群里。',
    firstSentence['en-US'] +
      ' We’ll be in the upstairs conference room to review the designs and pick a launch date. I’ll send the mockups before the meeting.',
    firstSentence['zh-TW'] +
      '我們在二樓會議室見，先看一下新設計，再決定上線時間。我會提前把設計稿傳到群組。',
  ),
};

export const HOME_COMPOSER = {
  label: copy('文字输入框', 'Text field', '文字輸入框'),
};

export const HOME_PLACES = {
  title: [
    copy('在任何应用里，', 'Write and rewrite', '在任何 App 裡，'),
    copy('帮你写，帮你改', 'by voice, in any app', '幫你寫，幫你改'),
  ],
  body: [
    copy(
      '写消息、回邮件、整理文档，或向 AI 提问。',
      'Messages, emails, documents, and AI prompts. ',
      '寫訊息、回郵件、整理文件，或向 AI 提問。',
    ),
    copy(
      '在你熟悉的应用里自然开口，Pressay 帮你把想法写清楚；想换个写法，说出要求就好。',
      'Say it naturally in the apps you already use. Pressay turns your thoughts into clear writing. Want it written differently? Just say how.',
      '在你熟悉的 App 裡自然開口，Pressay 幫你把想法寫清楚；想換個寫法，說出要求就好。',
    ),
  ],
  graphicLabel: copy(
    '消息、文档、开发工具和 AI 输入场景中的应用图标',
    'Apps used for messages, documents, development, and AI prompts',
    '訊息、文件、開發工具和 AI 輸入情境中的 App 圖示',
  ),
};

export const HOME_MODES = {
  title: copy('支持三种语音模式', 'Three voice modes', '支援三種語音模式'),
  cards: [
    {
      id: 'dictation',
      title: copy('口述模式', 'Dictation Mode', '口述模式'),
      body: copy(
        '自然说话，Pressay 帮你整理成文。',
        'Say it naturally. Pressay polishes your words.',
        '自然說話，Pressay 幫你整理成文。',
      ),
    },
    {
      id: 'translation',
      title: copy('翻译模式', 'Translation Mode', '翻譯模式'),
      body: copy(
        '用熟悉的语言说，Pressay 帮你翻译成文。',
        'Say it in a familiar language. Pressay translates.',
        '用熟悉的語言說，Pressay 幫你翻譯成文。',
      ),
    },
    {
      id: 'command',
      title: copy('指令模式', 'Command Mode', '指令模式'),
      body: copy(
        '说出你的要求，Pressay 帮你写好或改好。',
        'Say what you need. Pressay writes or edits.',
        '說出你的要求，Pressay 幫你寫好或改好。',
      ),
    },
  ],
};

export const HOME_DICTATION = {
  spoken: copy('你说', 'You say', '你說'),
  group: copy('项目讨论组', 'Project team', '專案討論群組'),
  recipient: copy('收件人　小林', 'To: Alex', '收件人　小林'),
  play: copy('播放轮播', 'Play examples', '播放輪播'),
  pause: copy('暂停轮播', 'Pause examples', '暫停輪播'),
  title: copy('口述模式', 'Dictation Mode', '口述模式'),
  examples: [
    {
      id: 'filler',
      title: copy('去除填充词', 'Fillers', '去除填充詞'),
      body: copy(
        '自动去除“嗯”“呃”“那个”等口头填充词，保留原意，让文字更清晰。',
        'Automatically remove fillers such as “um”, “uh”, and “you know” for clearer writing that keeps your meaning.',
        '自動去除「嗯」「呃」「那個」等口頭填充詞，保留原意，讓文字更清晰。',
      ),
      benefit: copy('自动去掉 3 个填充词', 'removes 3 fillers', '自動去掉 3 個填充詞'),
      parts: [
        { text: copy('嗯，', 'Um, ', '嗯，'), remove: true },
        { text: copy('那个，', 'you know, ', '那個，'), remove: true },
        { text: copy('我们明天上午十点，', 'Let’s ', '我們明天上午十點，'), remove: false },
        { text: copy('呃，', 'uh, ', '呃，'), remove: true },
        {
          text: copy(
            '一起讨论一下新方案吧。',
            'discuss the new plan tomorrow at ten.',
            '一起討論一下新方案吧。',
          ),
          remove: false,
        },
      ],
    },
    {
      id: 'repetition',
      title: copy('去除重复', 'Repeats', '去除重複'),
      body: copy(
        '自动去除说话时无意重复的词句，保留原意，让表达更简洁。',
        'Automatically remove words and phrases repeated by accident for concise writing that keeps your meaning.',
        '自動去除說話時無意重複的詞句，保留原意，讓表達更簡潔。',
      ),
      benefit: copy('重复的内容只写一次', 'removes repeated phrases', '重複的內容只寫一次'),
      parts: [
        { text: copy('我觉得，', 'I think, ', '我覺得，'), remove: true },
        {
          text: copy(
            '我觉得这个方向很好，我们',
            'I think this is a good direction. ',
            '我覺得這個方向很好，我們',
          ),
          remove: false,
        },
        { text: copy('可以', 'We can, ', '可以'), remove: true },
        { text: copy('可以继续推进。', 'We can keep going.', '可以繼續推進。'), remove: false },
      ],
    },
    {
      id: 'correction',
      title: copy('听懂改口', 'Corrections', '聽懂改口'),
      body: copy(
        '说到一半改了主意？自动识别明确的改口，只保留你最后确认的内容。',
        'Changed your mind mid-sentence? Keep your final correction and leave out the earlier version.',
        '說到一半改了主意？自動識別明確的改口，只保留你最後確認的內容。',
      ),
      benefit: copy('只保留改口后的时间', 'keeps the corrected time', '只保留改口後的時間'),
      parts: [
        { text: copy('我们周五', 'Let’s meet on ', '我們週五'), remove: false },
        {
          text: copy('上午十点，不，改成', 'Friday at ten—no, make that ', '上午十點，不，改成'),
          remove: true,
        },
        {
          text: copy(
            '下午两点开会，讨论下周的安排。',
            'Friday at two to discuss next week’s plans.',
            '下午兩點開會，討論下週的安排。',
          ),
          remove: false,
        },
      ],
    },
    {
      id: 'formatting',
      title: copy('自动排版', 'Formatting', '自動排版'),
      body: copy(
        '口述一封邮件，自动将称呼、正文和落款分段排好，保留你的原意。',
        'Dictate an email and automatically format the greeting, body, and sign-off, keeping your meaning intact.',
        '口述一封郵件，自動將稱呼、正文和落款分段排好，保留你的原意。',
      ),
      benefit: copy('自动分好称呼、正文和落款', 'formats the email', '自動分好稱呼、正文和落款'),
      parts: [
        {
          text: copy(
            '小林你好，项目会议改到周五下午两点。谢谢，小周。',
            'Hi Alex, our meeting is now Friday at 2 p.m. Thanks, Sam.',
            '小林你好，專案會議改到週五下午兩點。謝謝，小周。',
          ),
          remove: false,
        },
      ],
      result: copy(
        '小林你好，\n\n项目会议改到周五下午两点。\n\n谢谢，\n小周',
        'Hi Alex,\n\nOur meeting is now Friday at 2 p.m.\n\nThanks,\nSam',
        '小林你好，\n\n專案會議改到週五下午兩點。\n\n謝謝，\n小周',
      ),
    },
  ],
};

export const HOME_LANGUAGE = {
  body: copy(
    '中文里夹着英文，也能自然地说。',
    'Switch languages mid-sentence.',
    '中文裡夾著英文，也能自然地說。',
  ),
  sample: copy(
    '明天用 Zoom 做个 demo 吧。',
    'Let’s meet mañana on Zoom.',
    '明天用 Zoom 做個 demo 吧。',
  ),
  dictionaryTitle: copy('个人词典', 'Personal dictionary', '個人詞典'),
  dictionaryBody: copy(
    '常用的名字，按你习惯的方式写。',
    'Keep your preferred spelling for familiar names.',
    '常用的名字，按你習慣的方式寫。',
  ),
  nameLabel: copy('同事的名字', 'A colleague’s name', '同事的名字'),
  original: copy('小鹿', 'chase', '小鹿'),
  preferred: copy('小陆', 'Chase', '小陸'),
  next: copy('下次口述', 'Next time you dictate', '下次口述'),
  example: copy(
    '明天让小陆把设计稿发到群里。',
    'Ask Chase to share the designs tomorrow.',
    '明天讓小陸把設計稿發到群組裡。',
  ),
};

export const HOME_COMMAND = {
  rewrite: copy('改写选文', 'Rewrite', '改寫選文'),
  translate: copy('翻译选文', 'Translate', '翻譯選文'),
  compose: copy('写邮件', 'Draft email', '寫郵件'),
  title: copy('指令模式', 'Command Mode', '指令模式'),
  editTitle: copy('改写选中的文字', 'Rewrite selected text', '改寫選取的文字'),
  editBody: copy(
    '选中文字，说出要求，让表达更合你意。',
    'Select text and tell Pressay how you’d like it rewritten.',
    '選取文字，說出要求，讓表達更合你意。',
  ),
  editRaw: copy(
    '以前边想边打字，写到一半就忘了要说什么。现在用 Pressay，想到什么就直接说。',
    'I used to lose my train of thought halfway through typing. Now I just say what’s on my mind with Pressay.',
    '以前邊想邊打字，寫到一半就忘了要說什麼。現在用 Pressay，想到什麼就直接說。',
  ),
  editInstruction: copy(
    '改成一条简短的推文，加个表情和话题标签。',
    'Make this a short post for X. Add an emoji and hashtags.',
    '改成一則簡短的貼文，加個表情和主題標籤。',
  ),
  editResult: copy(
    '💡 灵感跑得比手快？我用 Pressay，想到就说，再也不怕打断思路了。',
    '💡 Ideas move faster than my fingers. With Pressay, I just speak and keep my train of thought.',
    '💡 靈感跑得比手快？我用 Pressay，想到就說，再也不怕打斷思路了。',
  ),
  editTags: copy(
    '#Pressay #语音输入 #高效工作',
    '#Pressay #VoiceInput #Productivity',
    '#Pressay #語音輸入 #高效工作',
  ),
  editLabel: copy(
    'X（Twitter）草稿编辑示意',
    'Editing a draft in X (Twitter)',
    'X（Twitter）草稿編輯示意',
  ),
  fieldTitle: copy('边说边翻译', 'Translate as you speak', '邊說邊翻譯'),
  fieldBody: copy(
    'Pressay 立即将你的语音翻译成你选择的语言，使用当地人习惯的表达方式。',
    'Pressay instantly translates your speech into your chosen language, using natural expressions familiar to native speakers.',
    'Pressay 立即將你的語音翻譯成你選擇的語言，使用當地人習慣的表達方式。',
  ),
  // WhatsApp voice translation and Gmail creation requirements are reused in this first experience case, without importing the internal implementation of the desktop app.
  fieldApp: 'WhatsApp',
  fieldLabel: copy('WhatsApp 聊天回复示意', 'Replying in WhatsApp', 'WhatsApp 聊天回覆示意'),
  fieldRaw: copy(
    '不好意思，我可能会晚到十分钟，你们先点菜吧。',
    'Sorry, I’m running about ten minutes late. Go ahead and order without me.',
    '不好意思，我可能會晚到十分鐘，你們先點菜吧。',
  ),
  fieldInstruction: copy('译成英文', 'Translated into Chinese', '譯成英文'),
  fieldResult: copy(
    'Sorry, I’m running about ten minutes late. Go ahead and order without me.',
    '不好意思，我可能会晚到十分钟，你们先点菜吧。',
    'Sorry, I’m running about ten minutes late. Go ahead and order without me.',
  ),
  translationTitle: copy('翻译模式', 'Translation Mode', '翻譯模式'),
  createTitle: copy('直接帮你写', 'Help me write', '直接幫你寫'),
  createBody: copy(
    '不用选中文字，直接说出写作要求，让 Pressay 帮你写好消息、邮件或文章。',
    'No need to select any text. Just say what you need, and Pressay will write a message, email, or article for you.',
    '不用選取文字，直接說出寫作要求，讓 Pressay 幫你寫好訊息、郵件或文章。',
  ),
  createInstruction: copy(
    '帮我写一封简短邮件，问对方明天下午能不能同步一下项目进展。',
    'Write a short email asking whether we can catch up on the project tomorrow afternoon.',
    '幫我寫一封簡短郵件，問對方明天下午能不能同步一下專案進度。',
  ),
  createResult: copy(
    '你好，\n\n明天下午方便一起同步一下项目进展吗？期待你的回复。\n\n祝好，\n李明',
    'Hi,\n\nWould you be available tomorrow afternoon for a quick catch-up on the project? Looking forward to hearing from you.\n\nBest,\nLi Ming',
    '你好，\n\n明天下午方便一起同步一下專案進度嗎？期待你的回覆。\n\n祝好，\n李明',
  ),
  createLabel: copy('Gmail 空草稿创作示意', 'Creating a draft in Gmail', 'Gmail 空白草稿創作示意'),
  screenTitle: copy('在任何地方翻译', 'Translate anywhere', '在任何地方翻譯'),
  screenBody: copy(
    '选中文字，说出翻译要求，让 Pressay 帮你译成需要的语言。',
    'Select text and tell Pressay which language to translate it into.',
    '選取文字，說出翻譯要求，讓 Pressay 幫你譯成需要的語言。',
  ),
  screenInstruction: copy('翻译成英文。', 'Translate into Chinese.', '翻譯成英文。'),
  screenApp: 'Chrome',
  articleLabel: copy(
    'Chrome 网页选文示意',
    'Selecting text on a page in Chrome',
    'Chrome 網頁選文示意',
  ),
  selection: copy(
    '明天下午三点，我们一起讨论新方案。',
    'Let’s discuss the new plan tomorrow at 3 p.m.',
    '明天下午三點，我們一起討論新方案。',
  ),
  translation: copy(
    'Let’s discuss the new plan tomorrow at 3 p.m.',
    '明天下午三点，我们一起讨论新方案。',
    'Let’s discuss the new plan tomorrow at 3 p.m.',
  ),
  screenResultTitle: copy('翻译结果', 'Translation', '翻譯結果'),
  copy: copy('复制', 'Copy', '複製'),
  resultLabel: copy(
    'Pressay 翻译结果示意',
    'Pressay translation result illustration',
    'Pressay 翻譯結果示意',
  ),
};

export const HOME_PRIVACY = {
  openSource: copy(
    'Pressay 已开源。任何人都能查看音频发往哪里，口述历史如何保存。',
    'Pressay is open source. Anyone can check where audio goes and how dictation history is saved.',
    'Pressay 已開源。任何人都能查看音訊發往哪裡，口述紀錄如何儲存。',
  ),
  github: copy('在 GitHub 查看', 'View on GitHub', '在 GitHub 查看'),
  title: copy('隐私优先设计', 'Private by design', '隱私優先設計'),
  points: [
    {
      id: 'retention',
      title: copy(
        '音频直达语音识别服务商',
        'Audio goes directly to the speech provider',
        '音訊直達語音辨識服務商',
      ),
      body: copy(
        '实时口述音频不经过 Pressay 服务器。转写后的文字在云端整理。',
        'Live audio bypasses Pressay’s servers. The transcript is refined in the cloud.',
        '即時口述音訊不經過 Pressay 伺服器。轉寫後的文字在雲端整理。',
      ),
    },
    {
      id: 'training',
      title: copy('数据不用于模型训练', 'No training on your data', '資料不用於模型訓練'),
      body: copy(
        'Pressay 不会用你的语音或文字训练模型。',
        'Pressay doesn’t train models on your voice or text.',
        'Pressay 不會用你的語音或文字訓練模型。',
      ),
    },
    {
      id: 'history',
      title: copy('历史只保存在设备上', 'History stays on your device', '歷史只保存在裝置上'),
      body: copy(
        '随时清空口述历史，或选择不保存。',
        'Clear your dictation history at any time or turn it off entirely.',
        '隨時清空口述紀錄，或選擇不儲存。',
      ),
    },
  ],
};

export const HOME_DEVICES = {
  title: copy(
    '电脑上，手机上，\n开口就成文',
    'On your computer. On your phone.\nTurn speech into writing.',
    '電腦上，手機上，\n開口就成文',
  ),
  body: copy(
    '写消息、回邮件、记下想法。说出你想表达的，Pressay 帮你整理成文。',
    'Write messages, reply to emails, and capture ideas. Say what’s on your mind, and let Pressay put it into words.',
    '寫訊息、回郵件、記下想法。說出你想表達的，Pressay 幫你整理成文。',
  ),
  sceneLabel: copy(
    '在电脑上口述工作笔记，在手机上口述日常消息',
    'Dictate work notes on a computer and everyday messages on a phone',
    '在電腦上口述工作筆記，在手機上口述日常訊息',
  ),
  phoneTitle: copy('周末见', 'Let’s catch up', '週末見'),
  phoneLines: [
    copy(
      '周六下午三点，去上次那家店喝咖啡吧。好久没聊了，正好聚聚！',
      'Coffee at three on Saturday? Let’s go to the same place as last time. It’s been a while!',
      '週六下午三點，去上次那家店喝咖啡吧。好久沒聊了，正好聚聚！',
    ),
  ],
  windowTitle: copy('笔记', 'Notes', '筆記'),
  noteTitle: copy('下周的三件事', 'Three things for next week', '下週的三件事'),
  noteLines: [
    copy(
      '周一和团队讨论新方案。',
      'Discuss the new plan with the team on Monday.',
      '週一和團隊討論新方案。',
    ),
    copy(
      '周三前整理好大家的反馈。',
      'Gather everyone’s feedback by Wednesday.',
      '週三前整理好大家的回饋。',
    ),
    copy(
      '周五上线前，再从头检查一遍。',
      'Do one final check before Friday’s launch.',
      '週五上線前，再從頭檢查一遍。',
    ),
  ],
  finish: copy('再点一下，结束录音', 'Tap again to stop recording', '再點一下，結束錄音'),
};

export const HOME_CTA = {
  title: copy('下一句，试着说出来', 'Give your keyboard a break.', '下一句，試著說出來'),
};

export const HOME_ASSISTANT = {
  ask: copy('询问', 'Ask', '詢問'),
  title: copy('Pressay 适合你吗？', 'Is Pressay right for you?', 'Pressay 適合你嗎？'),
  description: copy(
    '让 AI 助手帮你分析适用场景和局限。\n问题已预填，可修改后再发送。',
    'Ask an AI assistant about use cases and limitations. You can edit the prefilled question before sending.',
    '讓 AI 助手幫你分析適用情境和限制。\n問題已預填，可修改後再傳送。',
  ),
  question: copy(
    '请根据 Pressay 官网 {homepage}，分析它适合哪些使用场景、有哪些限制，并问我几个问题，帮助判断它是否适合我。',
    'Based on the Pressay website at {homepage}, explain which use cases it suits and what its limitations are. Ask me a few questions to help me decide whether it is right for me.',
    '請根據 Pressay 官網 {homepage}，分析它適合哪些使用情境、有哪些限制，並問我幾個問題，幫助判斷它是否適合我。',
  ),
};
