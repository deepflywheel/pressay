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
    `${tagline['zh-CN']}Pressay 是一款开源、隐私优先的 AI 语音输入法。开口就能写消息、回邮件、给 AI 下指令。音频直达识别服务，口述历史保存在本机。`,
    `${tagline['en-US']}. Pressay is an open-source, privacy-first AI dictation app. Write messages, emails and prompts by voice. History stays on your device.`,
    `${tagline['zh-TW']}Pressay 是一款開源、隱私優先的 AI 語音輸入法。開口就能寫訊息、回郵件、給 AI 下指令。音訊直達辨識服務，口述記錄保存在本機。`,
  ),
};

export const HOME_HERO = {
  comingSoon: copy('即将推出', 'coming soon', '即將推出'),
  category: copy('一款开源的语音输入法。', 'Open-source dictation.', '一款開源的語音輸入法。'),
  title: tagline,
  first: copy('按下说话，', 'Press, say,', '按下說話，'),
  second: copy('不必打字', 'don’t type', '不必打字'),
  lede: copy(
    '把随口说的话整理好，写在光标处。',
    'Pressay turns speech into clear writing, right where you type.',
    '把隨口說的話整理好，寫在游標處。',
  ),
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
  privacy: copy(
    '语音直达识别服务，不经过 Pressay 服务器。',
    'Dictation audio bypasses Pressay’s servers.',
    '語音直達辨識服務，不經過 Pressay 伺服器。',
  ),
  dataFlow: copy('查看数据流向', 'How it works', '查看資料流向'),
};

// Input rates are illustrative, not measured results.
export const HOME_CLAIMS = {
  typingWpm: 45,
  voiceWpm: 220,
  languages: copy('支持 100 多种语言', '100+ languages supported', '支援 100 多種語言'),
};

const firstSentence = copy(
  '明天的会改到下午三点。',
  'Let’s meet at three tomorrow.',
  '明天的會議改到下午三點。',
);

export const HOME_DEMO = {
  title: copy('打字和口述', 'Typing and dictation', '打字和口述'),
  intro: copy(
    '同一条消息，同一段时间。以下速度仅作示意。',
    'One message, two ways to write it. These speeds are illustrative.',
    '同一則訊息，同一段時間。以下速度僅供示意。',
  ),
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
  heading: copy('在常用的应用里直接说', 'Works where you write', '在常用的 App 裡直接說'),
  graphicLabel: copy(
    '消息、文档、开发工具和 AI 输入场景中的应用图标',
    'Apps used for messages, documents, development, and AI prompts',
    '訊息、文件、開發工具和 AI 輸入情境中的 App 圖示',
  ),
};

export const HOME_MODES = {
  title: copy('三种语音模式', 'Three voice modes', '三種語音模式'),
  cards: [
    {
      id: 'dictation',
      action: copy('口述', 'Dictate', '口述'),
      title: copy('口述模式', 'Dictation Mode', '口述模式'),
      body: copy(
        '按平时的语气说。Pressay 会去掉多余的词，改口时只保留最后的说法。',
        'Pressay skips the pauses and repetitions. If you change your mind, it keeps your correction.',
        '照平常的語氣說。Pressay 會去掉多餘的詞，改口時只保留最後的說法。',
      ),
    },
    {
      id: 'translation',
      action: copy('翻译', 'Translate', '翻譯'),
      title: copy('翻译模式', 'Translation Mode', '翻譯模式'),
      body: copy(
        '选好目标语言，照常说话。Pressay 会把译文写进当前输入框。',
        'Speak in your own language. Pressay writes the translation right where you’re typing.',
        '選好目標語言，照常說話。Pressay 會把譯文寫進目前的輸入框。',
      ),
    },
    {
      id: 'command',
      action: copy('指令', 'Command', '指令'),
      title: copy('指令模式', 'Command Mode', '指令模式'),
      body: copy(
        '说出要求，让 Pressay 帮你起草邮件，或改写选中的文字。',
        'Ask Pressay to draft an email or rewrite a passage you’ve selected.',
        '說出要求，讓 Pressay 幫你起草郵件，或改寫選取的文字。',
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
  title: copy('开源与隐私', 'Open source & privacy', '開源與隱私'),
  openSource: copy(
    'Pressay 的客户端和服务端都已开源。你可以查看代码，了解每句话的处理过程，也可以自行部署。',
    'The apps and server are open source. Read the code to see how Pressay handles your words, or run the server yourself.',
    'Pressay 的 App 和伺服器都已開源。你可以查看原始碼，瞭解每句話的處理過程，也可以自行部署。',
  ),
  github: copy('查看源码', 'Source code', '檢視原始碼'),
  dataFlow: copy('查看数据流向', 'How data flows', '查看資料流向'),
  points: [
    {
      id: 'retention',
      title: copy(
        '音频直达语音识别服务商',
        'Audio goes directly to the speech provider',
        '音訊直達語音辨識服務商',
      ),
      body: copy(
        '实时音频不经过 Pressay 服务器。Pressay 在云端整理转写后的文字。',
        'Live audio bypasses Pressay’s servers. Pressay refines the transcript in the cloud.',
        '即時音訊不經過 Pressay 伺服器。Pressay 在雲端整理轉寫後的文字。',
      ),
    },
    {
      id: 'training',
      title: copy('口述内容不用于训练', 'No model training', '口述內容不用於訓練'),
      body: copy(
        'Pressay 不把口述正文写入日志，也不用你的语音或文字训练模型。',
        'Pressay keeps dictation out of its logs and never trains models on your voice or text.',
        'Pressay 不把口述內容寫入日誌，也不用你的語音或文字訓練模型。',
      ),
    },
    {
      id: 'history',
      title: copy('历史记录留在本机', 'History stays on your device', '歷史紀錄留在本機'),
      body: copy(
        '随时清空口述历史，或选择不保存。',
        'Clear your dictation history at any time or turn it off entirely.',
        '隨時清空口述紀錄，或選擇不儲存。',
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

export const HOME_ASSISTANT = {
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
