import { SEO_ENTITY } from '../lib/seo';
import type { Copy } from './locale-copy';

// Shared copy for the public homepage and machine-readable site description.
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
    `${tagline['zh-CN']}Pressay 是一款开源、隐私优先的 AI 语音输入法。说话就能写消息、回邮件。口述音频直达语音识别服务商，不经过 Pressay 服务器。`,
    `${tagline['en-US']}. Pressay is an open-source, privacy-first AI dictation app. Audio goes directly to the speech recognition provider, bypassing Pressay’s servers.`,
    `${tagline['zh-TW']}Pressay 是一款開源、隱私優先的 AI 語音輸入法。說話就能寫訊息、回郵件。口述音訊直達語音辨識服務商，不經過 Pressay 伺服器。`,
  ),
};

export const HOME_HERO = {
  comingSoon: copy('即将推出', 'coming soon', '即將推出'),
  title: tagline,
  first: copy('按下说话，', 'Press, say,', '按下說話，'),
  second: copy('不必打字', 'don’t type', '不必打字'),
  lede: copy(
    '自然地说，Pressay 把你的话整理成清晰的文字，写进常用的应用。',
    'Speak naturally. Pressay turns your words into clear writing in the apps you use.',
    '自然地說，Pressay 把你的話整理成清楚的文字，寫進常用的 App。',
  ),
  open: copy('客户端和服务端开源。', 'Open-source dictation.', '用戶端和伺服器端開源。'),
  design: copy('了解隐私设计', 'Voice privacy', '瞭解隱私設計'),
  triggerMac: copy('按 Fn 说话', 'Press Fn to speak', '按 Fn 說話'),
  triggerWin: copy('按右 Alt 说话', 'Press right Alt', '按右 Alt 說話'),
  keyboard: copy('Pressay 键盘', 'Pressay Keyboard', 'Pressay 鍵盤'),
  example: copy('口述回复消息', 'Dictate a reply', '口述回覆訊息'),
  spoken: copy('你说', 'You say', '你說'),
  written: copy('Pressay 写下', 'Pressay writes', 'Pressay 寫下'),
  play: copy('播放演示', 'Play demo', '播放示範'),
  stop: copy('停止', 'Stop', '停止'),
  question: copy('你到哪儿了？', 'Where are you?', '你到哪裡了？'),
  placeholder: copy('信息', 'Message', '訊息'),
  speech: [
    { words: copy('嗯，', 'Um,', '嗯，'), removed: true, duration: 600 },
    { words: copy('我在', 'I’m at the', '我在'), removed: false, duration: 750 },
    {
      words: copy('南门，不对，', 'south gate. Sorry, the', '南門，不對，'),
      removed: true,
      duration: 1800,
    },
    {
      words: copy(
        '西门。你别绕了，我去找你。',
        'west gate. I’ll find you.',
        '西門。你別繞了，我去找你。',
      ),
      removed: false,
      duration: 1650,
    },
  ],
  result: copy(
    '我在西门。你别绕了，我去找你。',
    'I’m at the west gate. I’ll find you.',
    '我在西門。你別繞了，我去找你。',
  ),
  destination: copy(
    '口述音频直达语音识别服务商，',
    'Your audio goes directly to the speech recognition provider.',
    '口述音訊直達語音辨識服務商，',
  ),
  privacy: copy(
    '不经过 Pressay 服务器。',
    'It bypasses Pressay’s servers.',
    '不經過 Pressay 伺服器。',
  ),
};

export const HOME_CLAIMS = {
  languages: copy('支持 100 多种语言', '100+ languages supported', '支援 100 多種語言'),
};

export const HOME_PLACES = {
  heading: copy('在你熟悉的应用里，直接说', 'Works where you write', '在你熟悉的 App 裡，直接說'),
  graphicLabel: copy(
    '消息、文档、开发工具和 AI 输入场景中的应用图标',
    'Apps used for messages, documents, development, and AI prompts',
    '訊息、文件、開發工具和 AI 輸入情境中的 App 圖示',
  ),
};

export const HOME_MODES = {
  title: copy(
    '从一句回复，到一封邮件',
    'From a quick reply to a full email',
    '從一句回覆，到一封郵件',
  ),
  cards: [
    {
      id: 'dictation',
      action: copy('口述', 'Dictate', '口述'),
      title: copy('口述模式', 'Dictation Mode', '口述模式'),
      body: copy(
        '照常说话。Pressay 会去掉重复，保留你改口后的说法。',
        'Speak naturally. Pressay removes repetitions and keeps your corrections.',
        '照常說話。Pressay 會去掉重複，保留你改口後的說法。',
      ),
    },
    {
      id: 'translation',
      action: copy('翻译', 'Translate', '翻譯'),
      title: copy('翻译模式', 'Translation Mode', '翻譯模式'),
      body: copy(
        '用熟悉的语言说，Pressay 直接写入译文。',
        'Speak in your own language. Pressay writes the translation.',
        '用熟悉的語言說，Pressay 直接寫入譯文。',
      ),
    },
    {
      id: 'command',
      action: copy('指令', 'Command', '指令'),
      title: copy('指令模式', 'Command Mode', '指令模式'),
      body: copy(
        '说出要求，Pressay 帮你起草邮件或改写选中的文字。',
        'Ask Pressay to draft an email or rewrite selected text.',
        '說出要求，Pressay 幫你起草郵件或改寫選取的文字。',
      ),
    },
  ],
};

export const HOME_DICTATION = {
  spoken: copy('你说', 'You say', '你說'),
  group: copy('周末出游', 'Weekend plans', '週末出遊'),
  recipient: copy('收件人　小林', 'To: Alex', '收件人　小林'),
  play: copy('播放轮播', 'Play examples', '播放輪播'),
  pause: copy('暂停轮播', 'Pause examples', '暫停輪播'),
  title: copy('口述模式', 'Dictation Mode', '口述模式'),
  examples: [
    {
      id: 'filler',
      title: copy('去填充词', 'Fillers', '去填充詞'),
      body: copy(
        '自动去除“嗯”“呃”“那个”等口头填充词，保留原意，让文字更清晰。',
        'Automatically remove fillers such as “um”, “uh”, and “you know” for clearer writing that keeps your meaning.',
        '自動去除「嗯」「呃」「那個」等口頭填充詞，保留原意，讓文字更清晰。',
      ),
      benefit: copy('自动去掉 3 个填充词', 'removes 3 fillers', '自動去掉 3 個填充詞'),
      parts: [
        { text: copy('嗯，', 'Um, ', '嗯，'), remove: true },
        { text: copy('那个，', 'you know, ', '那個，'), remove: true },
        { text: copy('明天早上八点，', 'Let’s meet at eight ', '明天早上八點，'), remove: false },
        { text: copy('呃，', 'uh, ', '呃，'), remove: true },
        {
          text: copy(
            '在车站门口见吧。',
            'tomorrow morning outside the station.',
            '在車站門口見吧。',
          ),
          remove: false,
        },
      ],
    },
    {
      id: 'repetition',
      title: copy('去重复', 'Repeats', '去重複'),
      body: copy(
        '自动去除说话时无意重复的词句，保留原意，让表达更简洁。',
        'Automatically remove words and phrases repeated by accident for concise writing that keeps your meaning.',
        '自動去除說話時無意重複的詞句，保留原意，讓表達更簡潔。',
      ),
      benefit: copy('重复的内容只写一次', 'removes repeated phrases', '重複的內容只寫一次'),
      parts: [
        { text: copy('我带，', 'I’ll bring, ', '我帶，'), remove: true },
        {
          text: copy('我带帐篷，你记得', 'I’ll bring the tent. Can you ', '我帶帳篷，你記得'),
          remove: false,
        },
        { text: copy('记得', 'grab, ', '記得'), remove: true },
        { text: copy('带睡袋。', 'grab the sleeping bags?', '帶睡袋。'), remove: false },
      ],
    },
    {
      id: 'correction',
      title: copy('改口', 'Corrections', '改口'),
      body: copy(
        '说到一半改了主意？自动识别明确的改口，只保留你最后确认的内容。',
        'Changed your mind mid-sentence? Keep your final correction and leave out the earlier version.',
        '說到一半改了主意？自動識別明確的改口，只保留你最後確認的內容。',
      ),
      benefit: copy('只保留改口后的时间', 'keeps the corrected time', '只保留改口後的時間'),
      parts: [
        { text: copy('我们周五', 'Let’s leave on ', '我們週五'), remove: false },
        {
          text: copy('上午十点，不，改成', 'Friday at ten—no, make that ', '上午十點，不，改成'),
          remove: true,
        },
        {
          text: copy('下午两点出发。', 'Friday at two.', '下午兩點出發。'),
          remove: false,
        },
      ],
    },
    {
      id: 'formatting',
      title: copy('排版', 'Formatting', '排版'),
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
  title: copy('多语言混说', 'Mixed languages', '多語言混說'),
  body: copy(
    '中文夹着英文，也不用切换输入法。',
    'Switch languages without switching keyboards.',
    '中文夾著英文，也不用切換輸入法。',
  ),
  sample: copy(
    '明天用 Zoom 做个 demo 吧。',
    'Let’s meet mañana on Zoom.',
    '明天用 Zoom 做個 demo 吧。',
  ),
  dictionaryTitle: copy('个人词典', 'Personal dictionary', '個人詞典'),
  dictionaryBody: copy(
    '添加常用的人名和术语，Pressay 就会按你的习惯来写。',
    'Teach Pressay how to spell the names and terms you use.',
    '加入常用的人名和術語，Pressay 就會照你的習慣來寫。',
  ),
  original: copy('小鹿', 'chase', '小鹿'),
  preferred: copy('小陆', 'Chase', '小陸'),
  example: copy('你问问小陆去不去。', 'Ask Chase if he’s coming.', '你問問小陸去不去。'),
};

export const HOME_COMMAND = {
  rewrite: copy('改写', 'Rewrite', '改寫'),
  translate: copy('翻译', 'Translate', '翻譯'),
  compose: copy('写邮件', 'Draft email', '寫郵件'),
  emailExample: copy('看邮件示例', 'See the email example', '看郵件範例'),
  title: copy('指令模式', 'Command Mode', '指令模式'),
  editTitle: copy('改写选中的文字', 'Rewrite selected text', '改寫選取的文字'),
  editBody: copy(
    '选中文字，说出要求，让表达更合你意。',
    'Select text and tell Pressay how you’d like it rewritten.',
    '選取文字，說出要求，讓表達更合你意。',
  ),
  editRaw: copy(
    '这个周六，我们工作室会开门一天。想看看版画是怎么印出来的，欢迎来玩。',
    'We’re opening our studio this Saturday. Come see how we make our prints.',
    '這個週六，我們工作室會開門一天。想看看版畫是怎麼印出來的，歡迎來玩。',
  ),
  editInstruction: copy(
    '改成一条简短的推文，加个表情和话题标签。',
    'Make this a short post for X. Add an emoji and hashtags.',
    '改成一則簡短的貼文，加個表情和主題標籤。',
  ),
  editResult: copy(
    '🎨 周六工作室开放日，来看我们印版画吧！',
    '🎨 Open studio this Saturday! Stop by and see printmaking in action.',
    '🎨 週六工作室開放日，來看我們印版畫吧！',
  ),
  editTags: copy('#工作室开放日 #版画', '#OpenStudio #Printmaking', '#工作室開放日 #版畫'),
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
  // The examples use the same host apps as the desktop practice window.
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
    '给小林写封邮件，海报印五十张，不对，八十张。周五去取，问他今天能不能先打个样。',
    'Write to Alex. We’ll pick up 50, sorry, 80 posters on Friday. Ask for a proof today.',
    '幫我寫封信給小林，海報印五十張，不對，八十張。週五去拿，問他今天能不能先打樣。',
  ),
  createCorrection: copy('五十张，不对，', '50, sorry, ', '五十張，不對，'),
  createResult: copy(
    '小林你好，\n\n海报请印 80 张，我周五去取。\n今天能先打个样给我确认吗？\n\n谢谢，\n李明',
    'Hi Alex,\n\nCould you print 80 posters for pickup on Friday? Please send me a proof today.\n\nThanks,\nLi Ming',
    '小林你好，\n\n海報請印 80 張，我週五去拿。\n今天能先打樣給我確認嗎？\n\n謝謝，\n李明',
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
  label: copy('开源与隐私', 'Open Source & Privacy', '開源與隱私'),
  title: copy(
    '你的声音，\n比文字更私人。',
    'Your voice says\nmore than words.',
    '你的聲音，\n比文字更私人。',
  ),
  story: copy(
    '看到「我在西门」，朋友知道你在哪儿。听你说这句话，也许还听得出你刚跑了一路。',
    'Text “I’m at the west gate” and a friend knows where you are. Say it and they might hear you’re out of breath.',
    '看到「我在西門」，朋友知道你在哪裡。聽你說這句話，也許還聽得出你剛跑了一路。',
  ),
  reason: copy(
    '语气会透露你的心情，声纹甚至能让人认出你。所以在口述时，我们让音频绕过 Pressay 服务器。',
    'Your voice can reveal how you feel and even who you are. That’s why dictation audio bypasses our servers.',
    '語氣會透露你的心情，聲紋甚至能讓人認出你。所以在口述時，我們讓音訊繞過 Pressay 伺服器。',
  ),
  diagram: {
    label: copy('实时口述时的数据流向', 'How live dictation works', '即時口述時的資料流向'),
    provider: copy('语音识别服务商', 'Speech provider', '語音辨識服務商'),
    device: copy('你的设备', 'Your device', '你的裝置'),
    cloud: copy('Pressay 云端', 'Pressay cloud', 'Pressay 雲端'),
    audio: copy('口述音频', 'Dictation audio', '口述音訊'),
    transcript: copy('转写文字', 'Transcript', '轉錄文字'),
    context: copy('文字与必要上下文', 'Text and context', '文字與必要上下文'),
    result: copy('整理好的文字', 'Edited text', '整理好的文字'),
  },
  sourceTitle: copy('隐私，应该经得起验证。', 'Privacy you can verify.', '隱私，應該經得起驗證。'),
  sourceLabel: copy('开源', 'Open source', '開源'),
  openSource: copy(
    'Pressay 的客户端和服务端都以 MIT 许可开源。你可以查看音频发往哪里、文字如何处理，也可以自己部署服务。',
    'Our apps and server are open source under the MIT license. See where audio goes, how text is processed, or run your own server.',
    'Pressay 的用戶端和伺服器端皆以 MIT 授權條款開源。你可以查看音訊傳到哪裡、文字如何處理，也可以自行部署服務。',
  ),
  repository: copy('查看源代码', 'Explore the code', '檢視原始碼'),
  architecture: copy('语音处理架构', 'Voice and data flow', '語音處理架構'),
  architectureNote: copy('从麦克风到输入框', 'From mic to cursor', '從麥克風到輸入框'),
  selfHost: copy('自托管指南', 'Self-hosting guide', '自架指南'),
  selfHostNote: copy('部署服务与配置客户端', 'Server and client setup', '部署服務與設定用戶端'),
  github: copy('查看源码', 'Source code', '檢視原始碼'),
  dataFlow: copy('查看数据流向', 'How data flows', '查看資料流向'),
  points: [
    {
      id: 'audio',
      title: copy('谁会收到我的声音？', 'Where does my voice go?', '誰會收到我的聲音？'),
      body: copy(
        '口述音频直达语音识别服务商，不经过 Pressay 服务器。如果需要恢复整段录音，恢复服务商默认保留录音和转写文字。',
        'Audio goes to the speech recognition provider and bypasses Pressay’s servers. If recovery runs, its provider keeps recordings and transcripts by default.',
        '裝置直連語音辨識服務商，音訊不經過 Pressay 伺服器。復原整段錄音時，復原服務商預設保留錄音與轉錄文字。',
      ),
    },
    {
      id: 'history',
      title: copy('口述历史存在哪里？', 'Where is my history stored?', '口述紀錄存在哪裡？'),
      body: copy(
        '口述历史留在本机，可随时清空或关闭。主动发送反馈时，这条记录已有的本机录音也会发给 Pressay。',
        'History stays on your device. You can clear or disable it. If you send feedback, Pressay receives any recording saved with that entry.',
        '口述紀錄保存在本機，你可以清空或選擇不儲存。主動傳送意見回饋時，該筆紀錄如有本機錄音，也會一併傳給 Pressay。',
      ),
    },
    {
      id: 'text',
      title: copy('谁来整理文字？', 'Who refines the text?', '誰來整理文字？'),
      body: copy(
        'Pressay 和文字处理服务商在云端结合必要的上下文整理文字。Pressay 不用你的语音或文字训练模型。',
        'Pressay and its providers use the necessary context to refine text in the cloud. Pressay doesn’t train models on your audio or text.',
        'Pressay 和文字處理服務商會結合必要的上下文，在雲端整理轉寫後的文字。Pressay 不會用你的語音或文字訓練模型。',
      ),
    },
  ],
} as const;

// Shared proportions for the listening capsule in the demos and device illustration.
export const HOME_WAVEFORM = [8, 15, 23, 30, 21, 14, 7] as const;

export const HOME_DEVICES = {
  title: copy('下一句，用说的', 'Say it with Pressay', '下一句，用說的'),
  body: copy(
    '电脑上按一下快捷键，手机上用 Pressay 键盘。',
    'Use a shortcut on your computer or the Pressay keyboard on your phone.',
    '電腦上按一下快速鍵，手機上用 Pressay 鍵盤。',
  ),
  mac: copy(
    'Mac 上按一下 Fn 键，手机上用 Pressay 键盘。',
    'Tap Fn on your Mac or use the Pressay keyboard on your phone.',
    'Mac 上按一下 Fn 鍵，手機上用 Pressay 鍵盤。',
  ),
  windows: copy(
    'Windows 上按一下右 Alt 键，手机上用 Pressay 键盘。',
    'Tap the right Alt key on Windows or use the Pressay keyboard on your phone.',
    'Windows 上按一下右 Alt 鍵，手機上用 Pressay 鍵盤。',
  ),
};

export const HOME_CTA = {
  platforms: copy('按平台下载', 'Download by platform', '依平台下載'),
};
