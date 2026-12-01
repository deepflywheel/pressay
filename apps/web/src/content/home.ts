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
  savedTime: copy('1天', '1 day', '1天'),
  languages: copy('支持 100 多种语言', '100+ languages supported', '支援 100 多種語言'),
  saved: copy(
    'Pressay 帮你表达和写作，每周节省 1 天。',
    'Pressay helps you express yourself and write—saving you a day every week.',
    'Pressay 幫你表達和寫作，每週節省 1 天。',
  ),
};

export const HOME_DEMO = {
  typing: copy('QWERTY 键盘', 'QWERTY keyboard', 'QWERTY 鍵盤'),
  voice: copy('Pressay 语音键盘', 'Pressay voice keyboard', 'Pressay 語音鍵盤'),
  wordsPerMinute: copy('每分钟词数', 'Words per minute', '每分鐘詞數'),
  save: copy('节省', 'Save', '節省'),
  perWeek: copy('/周', '/week', '/週'),
  typingText: copy(
    '打到一半，下一句想说什么来着？',
    'What was I going to say after this?',
    '打到一半，下一句想說什麼來著？',
  ),
  voiceText: copy(
    '想说的话，就趁思路还在的时候说出来。不用急着组织语言，也不必担心下一句会忘。Pressay 帮你写下来，整理成清楚自然的文字。',
    'Say it while it’s fresh in your mind. You don’t need to get every word right. Pressay helps turn your thoughts into clear writing, so you can focus on what comes next.',
    '想說的話，就趁思路還在的時候說出來。不用急著組織語言，也不必擔心下一句會忘。Pressay 幫你寫下來，整理成清楚自然的文字。',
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
  body: copy(
    '写消息、回邮件、整理文档，或向 AI 提问。在你熟悉的应用里自然开口，Pressay 帮你把想法写清楚；想换个写法，说出要求就好。',
    'Messages, emails, documents, and AI prompts. Say it naturally in the apps you already use. Pressay turns your thoughts into clear writing. Want it written differently? Just say how.',
    '寫訊息、回郵件、整理文件，或向 AI 提問。在你熟悉的 App 裡自然開口，Pressay 幫你把想法寫清楚；想換個寫法，說出要求就好。',
  ),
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
  title: copy('口述模式', 'Dictation Mode', '口述模式'),
  examples: [
    {
      id: 'filler',
      title: copy('去除填充词', 'Remove filler words', '去除填充詞'),
      body: copy(
        '自动去除“嗯”“呃”“那个”等口头填充词，保留原意，让文字更清晰。',
        'Automatically remove fillers such as “um”, “uh”, and “you know” for clearer writing that keeps your meaning.',
        '自動去除「嗯」「呃」「那個」等口頭填充詞，保留原意，讓文字更清晰。',
      ),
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
      title: copy('去除重复', 'Remove repetitions', '去除重複'),
      body: copy(
        '自动去除说话时无意重复的词句，保留原意，让表达更简洁。',
        'Automatically remove words and phrases repeated by accident for concise writing that keeps your meaning.',
        '自動去除說話時無意重複的詞句，保留原意，讓表達更簡潔。',
      ),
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
      title: copy('自动编辑', 'Automatic editing', '自動編輯'),
      body: copy(
        '说到一半改了主意？自动识别明确的改口，只保留你最后确认的内容。',
        'Changed your mind mid-sentence? Keep your final correction and leave out the earlier version.',
        '說到一半改了主意？自動識別明確的改口，只保留你最後確認的內容。',
      ),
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
      title: copy('自动格式化', 'Automatic formatting', '自動格式化'),
      body: copy(
        '口述一封邮件，自动将称呼、正文和落款分段排好，保留你的原意。',
        'Dictate an email and automatically format the greeting, body, and sign-off, keeping your meaning intact.',
        '口述一封郵件，自動將稱呼、正文和落款分段排好，保留你的原意。',
      ),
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
    '用熟悉的语言说，多种语言混着说也可以。Pressay 自动识别语言，把你的话整理成清晰的文字。',
    'Say it in a familiar language, or mix languages naturally. Pressay automatically detects the languages you use and turns your speech into clear writing.',
    '用熟悉的語言說，多種語言混著說也可以。Pressay 自動識別語言，把你的話整理成清晰的文字。',
  ),
  sample: copy(
    '这版 design 很清楚，我们就按这个方向继续。',
    'The new design is clear. Let’s keep moving in this direction.',
    '這版 design 很清楚，我們就按這個方向繼續。',
  ),
  dictionaryTitle: copy('个人词典', 'Personal dictionary', '個人詞典'),
  dictionaryBody: copy(
    '常用的人名、产品名和专业术语，Pressay 帮你记住。从修改中自动学习，也可手动添加，在不同应用中都按你的写法成文。',
    'Pressay remembers the names, product names, and specialist terms you use. It learns from your corrections or words you add yourself, keeping your vocabulary consistent across apps.',
    '常用的人名、產品名和專業術語，Pressay 幫你記住。從修改中自動學習，也可手動新增，在不同 App 中都照你的寫法成文。',
  ),
  dictionaryAll: copy('全部', 'All', '全部'),
  dictionaryAuto: copy('自动添加', 'Auto-added', '自動新增'),
  dictionaryManual: copy('手动添加', 'Manually-added', '手動新增'),
  dictionaryScene: copy(
    'Pressay 桌面端个人词典示意',
    'Pressay desktop personal dictionary illustration',
    'Pressay 桌面端個人詞典示意',
  ),
  languageScene: copy('十二种语言的问候', 'Greetings in twelve languages', '十二種語言的問候'),
  greetings: [
    '你好',
    'Hello',
    'Bonjour',
    'こんにちは',
    'Hola',
    '안녕하세요',
    'Ciao',
    'Hallo',
    'Olá',
    'مرحبا',
    'नमस्ते',
    'Привет',
  ],
  terms: ['OpenAI', 'ChatGPT', 'Anthropic', 'Claude', 'Google', 'Gemini', 'DeepSeek', 'Midjourney'],
};

export const HOME_COMMAND = {
  title: copy('指令模式', 'Command Mode', '指令模式'),
  editTitle: copy('改写选中的文字', 'Rewrite selected text', '改寫選取的文字'),
  editBody: copy(
    '选中文字，说出要求，让表达更合你意。',
    'Select text and tell Pressay how you’d like it rewritten.',
    '選取文字，說出要求，讓表達更合你意。',
  ),
  editRaw: copy(
    '最近开始用 Pressay 口述消息、邮件和文档，不用边想边打字，思路也不容易被打断了。',
    'I’ve started using Pressay to turn spoken ideas into messages, emails, and documents. I spend less time typing and keep my train of thought.',
    '最近開始用 Pressay 口述訊息、郵件和文件，不用邊想邊打字，思路也不容易被打斷了。',
  ),
  editInstruction: copy(
    '改写成一条自信、有感染力的推文，加入表情符号和话题标签。',
    'Rewrite this as a confident, engaging X post with emojis and hashtags.',
    '改寫成一則自信、有感染力的貼文，加入表情符號和話題標籤。',
  ),
  editResult: copy(
    '💡 好想法，别让打字打断。\n\n开口说，Pressay 帮我把想法整理成消息、邮件和文档。✨\n\n少一点敲字，多一点表达。🎙️',
    '💡 Keep your ideas moving.\n\nI speak. Pressay turns my thoughts into messages, emails, and docs. ✨\n\nLess typing. More creating. 🎙️',
    '💡 好想法，別讓打字打斷。\n\n開口說，Pressay 幫我把想法整理成訊息、郵件和文件。✨\n\n少一點敲字，多一點表達。🎙️',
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
    '这是产品信息，价格是 9 美元，尺寸是 30，我们提供免费退货。',
    'Here is the product information: the price is $9, the size is 30, and we offer free returns.',
    '這是產品資訊，價格是 9 美元，尺寸是 30，我們提供免費退貨。',
  ),
  fieldInstruction: copy('译为英语', 'Translate to Chinese', '譯為英語'),
  fieldResult: copy(
    'Here is the product information: the price is $9, the size is 30, and we offer free returns.',
    '这是产品信息，价格是 9 美元，尺寸是 30，我们提供免费退货。',
    'Here is the product information: the price is $9, the size is 30, and we offer free returns.',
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
  title: copy('隐私优先设计', 'Private by design', '隱私優先設計'),
  points: [
    {
      id: 'retention',
      title: copy(
        '语音识别音频不发送到我们的服务器',
        'Audio for speech recognition isn’t sent to our servers',
        '語音辨識音訊不傳送到我們的伺服器',
      ),
      body: copy(
        '用于语音识别的录音从你的设备直接发送给语音识别服务商。',
        'Your device sends this audio directly to the speech recognition provider.',
        '用於語音辨識的錄音從你的裝置直接傳送給語音辨識服務商。',
      ),
    },
    {
      id: 'training',
      title: copy('数据不用于模型训练', 'No training on your data', '資料不用於模型訓練'),
      body: copy(
        '我们和任何服务商均不会使用您的数据训练模型。',
        'Neither we nor any service provider use your data to train models.',
        '我們和任何服務商均不會使用您的資料訓練模型。',
      ),
    },
    {
      id: 'history',
      title: copy('历史只保存在设备上', 'History stays on your device', '歷史只保存在裝置上'),
      body: copy(
        '您的输入历史只保存在设备上，可随时查看或清空。',
        'Your dictation history stays on your device, ready to view or clear at any time.',
        '您的輸入歷史只保存在裝置上，可隨時查看或清空。',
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
  pending: copy('即将推出', 'Coming soon', '即將推出'),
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
  title: copy('按下说话，不必打字', 'Press, say, don’t type', '按下說話，不必打字'),
};

export const HOME_ASSISTANT = {
  ask: copy('询问', 'Ask', '詢問'),
  title: copy(
    '不确定 Pressay 是否适合你？',
    'Is Pressay right for you?',
    '不確定 Pressay 是否適合你？',
  ),
  question: copy(
    '请根据 Pressay 官网 {homepage}，分析它适合哪些使用场景、有哪些限制，并问我几个问题，帮助判断它是否适合我。',
    'Based on the Pressay website at {homepage}, explain which use cases it suits and what its limitations are. Ask me a few questions to help me decide whether it is right for me.',
    '請根據 Pressay 官網 {homepage}，分析它適合哪些使用情境、有哪些限制，並問我幾個問題，幫助判斷它是否適合我。',
  ),
};
