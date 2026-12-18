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
  title: tagline,
  first: copy('按下说话，', 'Press, say,', '按下說話，'),
  second: copy('不必打字', 'don’t type', '不必打字'),
  open: copy('开源语音输入法。', 'Open-source dictation.', '開源語音輸入法。'),
  privacy: copy(
    '口述时，你的声音不经过 Pressay 服务器。',
    'When you dictate, your audio bypasses Pressay’s servers.',
    '口述時，你的聲音不經過 Pressay 伺服器。',
  ),
  triggerMac: copy('按 Fn 说话', 'Press Fn to speak', '按 Fn 說話'),
  triggerWin: copy('按右 Alt 说话', 'Press right Alt', '按右 Alt 說話'),
  keyboard: copy('Pressay 键盘', 'Pressay Keyboard', 'Pressay 鍵盤'),
  example: copy('口述回复消息', 'Dictate a reply', '口述回覆訊息'),
  incoming: copy('你到哪儿了？', 'Where are you?', '你到哪裡了？'),
  placeholder: copy('信息', 'Message', '訊息'),
  spoken: copy('你说', 'You say', '你說'),
  written: copy('Pressay 写下', 'Pressay writes', 'Pressay 寫下'),
  play: copy('播放演示', 'Play demo', '播放示範'),
  stop: copy('停止', 'Stop', '停止'),
  replay: copy('重播演示', 'Replay demo', '重播示範'),
  close: copy('收起演示', 'Close demo', '收起示範'),
  speech: [
    { words: copy('嗯，', 'Um,', '嗯，'), removed: true },
    { words: copy('我在', 'I’m at the', '我在'), removed: false },
    {
      words: copy('南门，不对，', 'south gate. Sorry, the', '南門，不對，'),
      removed: true,
    },
    {
      words: copy(
        '西门。你别绕了，我去找你。',
        'west gate. I’ll find you.',
        '西門。你別繞了，我去找你。',
      ),
      removed: false,
    },
  ],
  result: copy(
    '我在西门。你别绕了，我去找你。',
    'I’m at the west gate. I’ll find you.',
    '我在西門。你別繞了，我去找你。',
  ),
};

// The machine-readable overview keeps detailed capabilities off the landing page.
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

export const HOME_COMMAND = {
  editTitle: copy('改写选中的文字', 'Rewrite selected text', '改寫選取的文字'),
  editBody: copy(
    '选中文字，说出要求，让表达更合你意。',
    'Select text and tell Pressay how you’d like it rewritten.',
    '選取文字，說出要求，讓表達更合你意。',
  ),
  fieldTitle: copy('边说边翻译', 'Translate as you speak', '邊說邊翻譯'),
  fieldBody: copy(
    'Pressay 立即将你的语音翻译成你选择的语言，使用当地人习惯的表达方式。',
    'Pressay instantly translates your speech into your chosen language, using natural expressions familiar to native speakers.',
    'Pressay 立即將你的語音翻譯成你選擇的語言，使用當地人習慣的表達方式。',
  ),
  createTitle: copy('直接帮你写', 'Help me write', '直接幫你寫'),
  createBody: copy(
    '不用选中文字，直接说出写作要求，让 Pressay 帮你写好消息、邮件或文章。',
    'No need to select any text. Just say what you need, and Pressay will write a message, email, or article for you.',
    '不用選取文字，直接說出寫作要求，讓 Pressay 幫你寫好訊息、郵件或文章。',
  ),
  screenTitle: copy('在任何地方翻译', 'Translate anywhere', '在任何地方翻譯'),
  screenBody: copy(
    '选中文字，说出翻译要求，让 Pressay 帮你译成需要的语言。',
    'Select text and tell Pressay which language to translate it into.',
    '選取文字，說出翻譯要求，讓 Pressay 幫你譯成需要的語言。',
  ),
};

export const HOME_PRIVACY = {
  label: copy('开源与隐私', 'Open Source & Privacy', '開源與隱私'),
  title: copy(
    '你的声音，比文字更私人。',
    'Your voice says more than words.',
    '你的聲音，比文字更私人。',
  ),
  reason: copy(
    '口述时，音频从你的设备直达语音识别服务商，',
    'When you dictate, audio goes directly from your device to the speech recognition provider.',
    '口述時，音訊從你的裝置直達語音辨識服務商，',
  ),
  bypass: copy(
    '不经过 Pressay 服务器。',
    'It bypasses Pressay’s servers.',
    '不經過 Pressay 伺服器。',
  ),
  diagram: {
    label: copy('实时口述时的数据流向', 'How live dictation works', '即時口述時的資料流向'),
    provider: copy('语音识别服务商', 'Speech provider', '語音辨識服務商'),
    providerChoice: copy('你可以自行选择', 'You choose', '你可以自行選擇'),
    device: copy('你的设备', 'Your device', '你的裝置'),
    localHistory: copy('口述历史仅存本机', 'History stays local', '口述記錄僅存本機'),
    cloud: copy('Pressay 云端', 'Pressay cloud', 'Pressay 雲端'),
    textRetention: copy('处理后不保留正文', 'Text isn’t retained', '處理後不保留正文'),
    audio: copy('口述音频', 'Dictation audio', '口述音訊'),
    context: copy('转写文字与必要上下文', 'Transcript and context', '轉寫文字與必要上下文'),
  },
  sourceTitle: copy(
    '从客户端到服务端，\n全部开源。',
    'Open source,\nfrom app to server.',
    '從用戶端到伺服器端，\n全部開源。',
  ),
  license: copy(
    '语音发给谁，源码可查。采用 MIT 许可，支持自行部署。',
    'Check where your audio goes or host Pressay yourself. The code is MIT licensed.',
    '語音傳給誰，原始碼可查。採用 MIT 授權，支援自行架設。',
  ),
  openSource: copy(
    'Pressay 的客户端和服务端都以 MIT 许可开源。你可以查看音频发往哪里、文字如何处理，也可以自己部署服务。',
    'Our apps and server are open source under the MIT license. See where audio goes, how text is processed, or run your own server.',
    'Pressay 的用戶端和伺服器端皆以 MIT 授權條款開源。你可以查看音訊傳到哪裡、文字如何處理，也可以自行部署服務。',
  ),
  repository: copy('在 GitHub 查看源码', 'View source on GitHub', '在 GitHub 檢視原始碼'),
  architecture: copy('语音处理架构', 'Voice and data flow', '語音處理架構'),
  selfHost: copy('自托管指南', 'Self-hosting guide', '自架指南'),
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

// Shared proportions for the listening capsule and speech examples.
export const HOME_WAVEFORM = [8, 15, 23, 30, 21, 14, 7] as const;

export const HOME_DEVICES = {
  title: copy('下一句，用说的', 'Say it with Pressay', '下一句，用說的'),
  body: copy(
    '电脑上按一下快捷键，手机上用 Pressay 键盘。',
    'Use a shortcut on your computer or the Pressay keyboard on your phone.',
    '電腦上按一下快速鍵，手機上用 Pressay 鍵盤。',
  ),
};

export const HOME_CTA = {
  platforms: copy('其他平台', 'Other platforms', '其他平台'),
};
