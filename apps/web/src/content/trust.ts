import type { Copy } from './locale-copy';

export const TRUST_TITLE: Copy = {
  'zh-CN': '隐私与数据安全',
  'en-US': 'Privacy and data security',
  'zh-TW': '隱私與資料安全',
};

export const TRUST_COPY = {
  heading: {
    'zh-CN': '你的语音和文字，\n分别发给谁？',
    'en-US': 'Where do your voice and text go?',
    'zh-TW': '你的語音和文字，\n分別傳給誰？',
  },
  intro: {
    'zh-CN':
      '语音识别时，音频从你的设备直达识别服务商，不经过 Pressay 服务器。Pressay 和文字处理服务商在云端整理转写文字，使用本次任务所需的上下文。',
    'en-US':
      'Your device sends dictation audio directly to the speech recognition provider, bypassing Pressay’s servers. Pressay and its text processing providers refine the transcript in the cloud using the context needed for your task.',
    'zh-TW':
      '語音辨識時，音訊從你的裝置直接傳給辨識服務商，不經過 Pressay 伺服器。Pressay 和文字處理服務商在雲端整理轉錄文字，使用這次任務所需的上下文。',
  },
  safeguards: {
    'zh-CN': '口述历史保存在你的设备上，词典条目随账户同步。Pressay 不使用你的语音或文字训练模型。',
    'en-US':
      'Dictation history stays on your device. Your dictionary syncs through your account. Pressay does not use your voice or text to train models.',
    'zh-TW':
      '口述記錄儲存在你的裝置上，詞典條目隨帳戶同步。Pressay 不會使用你的語音或文字訓練模型。',
  },
  navigation: { 'zh-CN': '页内导航', 'en-US': 'On this page', 'zh-TW': '頁內導覽' },
  data: { 'zh-CN': '数据流向', 'en-US': 'How data moves', 'zh-TW': '資料流向' },
  viewData: { 'zh-CN': '查看数据流向', 'en-US': 'See how data moves', 'zh-TW': '查看資料流向' },
  dataIntro: {
    'zh-CN': '哪些数据会发出，谁会收到，又会保留多久？',
    'en-US': 'What gets sent, who receives it, and how long is it kept?',
    'zh-TW': '哪些資料會送出，誰會收到，又會保留多久？',
  },
  providersLink: {
    'zh-CN': '查看服务商和处理地区',
    'en-US': 'See providers and processing locations',
    'zh-TW': '查看服務商和處理地區',
  },
  sent: { 'zh-CN': '发送内容', 'en-US': 'What is sent', 'zh-TW': '傳送內容' },
  recipient: { 'zh-CN': '接收方', 'en-US': 'Who receives it', 'zh-TW': '接收方' },
  retention: { 'zh-CN': '留存', 'en-US': 'Retention', 'zh-TW': '保留方式' },
  providersIntro: {
    'zh-CN': '按服务用途查看接收方、处理地域和接收的数据。',
    'en-US': 'See who receives data, where it is processed, and what each service receives.',
    'zh-TW': '依服務用途查看接收方、處理地區和接收的資料。',
  },
  policyLink: {
    'zh-CN': '查看隐私政策中的披露',
    'en-US': 'Read the disclosures in the Privacy Policy',
    'zh-TW': '查看隱私權政策中的揭露',
  },
  controls: { 'zh-CN': '管理你的数据', 'en-US': 'Manage your data', 'zh-TW': '管理你的資料' },
  controlsLink: {
    'zh-CN': '查看完整的数据控制说明',
    'en-US': 'See all data controls',
    'zh-TW': '查看完整的資料控制說明',
  },
} satisfies Record<string, Copy>;

export const TRUST_ROUTES = [
  {
    title: {
      'zh-CN': '语音直达识别服务商',
      'en-US': 'Audio goes straight to the speech provider',
      'zh-TW': '語音直達辨識服務商',
    },
    body: {
      'zh-CN':
        '实时识别默认使用 Soniox。两家服务都可用时，你也可以选择阿里云百炼。音频不经过 Pressay 服务器。',
      'en-US':
        'Soniox is the default for live transcription. When both services are available, you can choose Alibaba Cloud Model Studio. Your audio bypasses Pressay’s servers.',
      'zh-TW':
        '即時辨識預設使用 Soniox。兩家服務都可用時，你也可以選擇阿里雲百煉。音訊不經過 Pressay 伺服器。',
    },
  },
  {
    title: {
      'zh-CN': '文字由 Pressay 在云端整理',
      'en-US': 'Text is refined in the cloud',
      'zh-TW': '文字由 Pressay 在雲端整理',
    },
    body: {
      'zh-CN': 'Pressay 和文字处理服务商会收到转写结果及必要上下文，例如光标前后的文字。',
      'en-US':
        'Pressay and its text processing providers receive the transcript and necessary context, such as text around the cursor.',
      'zh-TW': 'Pressay 和文字處理服務商會收到轉錄結果及必要上下文，例如游標前後的文字。',
    },
  },
] satisfies { title: Copy; body: Copy }[];

interface Scenario {
  title: Copy;
  summary: Copy;
  sent: Copy;
  recipient: Copy;
  retention: Copy;
  link?: { label: Copy; path: string };
}

export const TRUST_SCENARIOS: readonly Scenario[] = [
  {
    title: { 'zh-CN': '实时语音识别', 'en-US': 'Live speech recognition', 'zh-TW': '即時語音辨識' },
    summary: {
      'zh-CN': '设备直连 Soniox 或阿里云百炼。',
      'en-US': 'Your device connects directly to Soniox or Alibaba Cloud Model Studio.',
      'zh-TW': '裝置直連 Soniox 或阿里雲百煉。',
    },
    sent: {
      'zh-CN': '本次口述的实时音频和用于识别的词典词条。',
      'en-US': 'Live audio and dictionary entries used for recognition.',
      'zh-TW': '這次口述的即時音訊和用於辨識的詞典條目。',
    },
    recipient: {
      'zh-CN':
        '设备优先连接你在设置中选择的服务，默认是 Soniox。如果连接失败，设备可能尝试另一家可用的服务。',
      'en-US':
        'Your device tries the provider you chose in Settings, or Soniox by default. If the connection fails, it may try the other service if available.',
      'zh-TW':
        '裝置優先連線至你在設定中選擇的服務，預設為 Soniox。如果連線失敗，裝置可能嘗試另一家可用的服務。',
    },
    retention: {
      'zh-CN':
        '「保存历史」决定本机录音保留多久。服务商的留存规则见 Pressay 设置中列出的隐私政策。',
      'en-US':
        'Your history settings control how long your device keeps recordings. See each provider’s privacy policy in Pressay settings for its retention rules.',
      'zh-TW':
        '「保存歷史紀錄」決定本機錄音保留多久。服務商的保留方式請見 Pressay 設定中列出的隱私權政策。',
    },
    link: { label: TRUST_COPY.providersLink, path: '/trust/#third-party-services' },
  },
  {
    title: { 'zh-CN': '整段录音恢复', 'en-US': 'Full-recording recovery', 'zh-TW': '整段錄音復原' },
    summary: {
      'zh-CN': 'ElevenLabs 默认保留收到的整段录音和转写文字。',
      'en-US': 'ElevenLabs keeps the full recording and transcript by default.',
      'zh-TW': 'ElevenLabs 預設保留收到的整段錄音和轉錄文字。',
    },
    sent: {
      'zh-CN':
        '整段录音（最长 9 分钟）和词典词条。实时识别中断或额度用尽时，可能自动恢复文字。你也可以从历史记录手动恢复。',
      'en-US':
        'The full recording (up to 9 minutes) and dictionary entries. Recovery may start automatically if live recognition stops or your quota runs out. You can also start it from History.',
      'zh-TW':
        '整段錄音（最長 9 分鐘）和詞典條目。即時辨識中斷或額度用盡時，可能自動復原文字。你也可以從歷史紀錄手動復原。',
    },
    recipient: {
      'zh-CN': '你的设备将录音直接发给 ElevenLabs，不经过 Pressay 服务器。',
      'en-US':
        'Your device sends the recording directly to ElevenLabs, bypassing Pressay’s servers.',
      'zh-TW': '你的裝置將錄音直接傳給 ElevenLabs，不經過 Pressay 伺服器。',
    },
    retention: {
      'zh-CN': '该服务默认保留录音和转写文字。',
      'en-US': 'The service retains audio and transcripts by default.',
      'zh-TW': '該服務預設保留錄音和轉錄文字。',
    },
  },
  {
    title: {
      'zh-CN': '文字整理与指令',
      'en-US': 'Text refinement and commands',
      'zh-TW': '文字整理與指令',
    },
    summary: {
      'zh-CN': '按任务发送转写文字、上下文或你选中的文字',
      'en-US': 'The request may include transcribed text, context, or text you selected.',
      'zh-TW': '依任務傳送轉錄文字、上下文或你選取的文字',
    },
    sent: {
      'zh-CN':
        '转写文字、词典词条和必要的上下文。电脑上可能包含当前应用和窗口中可读取的文字，手机上可能包含当前输入框中光标前后的文字和应用标识。使用指令时，也可能包含你选中的文字。',
      'en-US':
        'The transcript, dictionary entries, and necessary context. On a computer, this can include text from the active app and window. On a phone, it can include text around the cursor in the current field and the app identifier. A command may also include text you selected.',
      'zh-TW':
        '轉錄文字、詞典條目和必要的上下文。電腦上可能包含目前 App 和視窗中可讀取的文字，手機上可能包含目前輸入欄位中游標前後的文字和 App 識別碼。使用指令時，也可能包含你選取的文字。',
    },
    recipient: {
      'zh-CN': 'Pressay 与用于完成请求的文字处理服务。',
      'en-US': 'Pressay and the text processing services used for the request.',
      'zh-TW': 'Pressay 與用於完成請求的文字處理服務。',
    },
    retention: {
      'zh-CN': 'Pressay 在请求期间处理正文。供应商的留存见其服务政策。',
      'en-US':
        'Pressay processes the text for the duration of the request. Providers describe their retention practices in their own policies.',
      'zh-TW': 'Pressay 在請求期間處理正文。供應商的保留方式請見其服務政策。',
    },
  },
  {
    title: {
      'zh-CN': '自动添加到词典',
      'en-US': 'Automatic dictionary additions',
      'zh-TW': '自動新增至詞典',
    },
    summary: {
      'zh-CN': '可能处理输入框修改前后的文字和应用名称',
      'en-US': 'This may use the text field before and after your edit and the app name.',
      'zh-TW': '可能處理輸入框修改前後的文字和 App 名稱',
    },
    sent: {
      'zh-CN': '刚写入的文字、输入框修改前后的内容，以及可取得的应用名称。',
      'en-US':
        'The text just inserted, the contents of the field before and after your edit, and the app name when available.',
      'zh-TW': '剛寫入的文字、輸入框修改前後的內容，以及可取得的 App 名稱。',
    },
    recipient: {
      'zh-CN': 'Pressay 与用于筛选词条的文字处理服务。',
      'en-US': 'Pressay and the text processing services used to identify dictionary entries.',
      'zh-TW': 'Pressay 與用於篩選詞條的文字處理服務。',
    },
    retention: {
      'zh-CN': 'Pressay 返回结果后丢弃请求内容。',
      'en-US': 'Pressay discards the request content after returning the result.',
      'zh-TW': 'Pressay 傳回結果後即丟棄請求內容。',
    },
    link: {
      label: {
        'zh-CN': '查看供应商留存说明',
        'en-US': 'See provider retention details',
        'zh-TW': '查看供應商資料保留說明',
      },
      path: '/data-controls/#dictionary-learning',
    },
  },
  {
    title: { 'zh-CN': '主动提交反馈', 'en-US': 'Feedback you send', 'zh-TW': '主動提交意見回饋' },
    summary: {
      'zh-CN': '如果该条记录有本机录音，发送反馈时会一并上传',
      'en-US': 'If the entry has a local recording, sending feedback uploads it too.',
      'zh-TW': '若該筆紀錄有本機錄音，送出意見回饋時會一併上傳',
    },
    sent: {
      'zh-CN': '你写的反馈、这条口述的文字和已保存的上下文、本机录音（如有）及设备诊断信息。',
      'en-US':
        'Your feedback, the text and saved context for that entry, its local recording if available, and device diagnostics.',
      'zh-TW': '你寫的意見回饋、這筆口述的文字和已儲存的上下文、本機錄音（如有）及裝置診斷資訊。',
    },
    recipient: {
      'zh-CN': 'Pressay。所附录音由设备直接上传至 Pressay 的私有存储。',
      'en-US':
        'Pressay. Your device uploads attached recordings directly to Pressay’s private storage.',
      'zh-TW': 'Pressay。所附錄音由裝置直接上傳至 Pressay 的私有儲存空間。',
    },
    retention: {
      'zh-CN': '反馈及所附录音保存 90 天，注销账户时一并删除。',
      'en-US':
        'Feedback and attached recordings are kept for 90 days and deleted if you delete your account.',
      'zh-TW': '意見回饋及所附錄音保留 90 天，刪除帳戶時一併刪除。',
    },
  },
];

export const TRUST_CONTROLS = [
  {
    title: { 'zh-CN': '历史与录音', 'en-US': 'History and recordings', 'zh-TW': '歷史紀錄與錄音' },
    body: {
      'zh-CN': '在 App 中调整「保存历史」或提前删除单条记录。',
      'en-US': 'Change how long the app keeps history, or delete individual entries.',
      'zh-TW': '在 App 中調整「保存歷史紀錄」或提前刪除單筆紀錄。',
    },
  },
  {
    title: { 'zh-CN': '个人词典', 'en-US': 'Personal dictionary', 'zh-TW': '個人詞典' },
    body: {
      'zh-CN': '在个人词典中查看或删除词条。词条随账户同步到其他设备。',
      'en-US':
        'View or delete entries in your personal dictionary. Entries sync to your other devices through your account.',
      'zh-TW': '在個人詞典中查看或刪除詞條。詞條隨帳戶同步到其他裝置。',
    },
  },
  {
    title: { 'zh-CN': '注销账户', 'en-US': 'Account deletion', 'zh-TW': '刪除帳戶' },
    body: {
      'zh-CN': '在 App 中提交注销。账户数据的删除和保留规则见隐私政策。',
      'en-US':
        'Request account deletion in the app. The Privacy Policy explains what account data is deleted or kept.',
      'zh-TW': '在 App 中申請刪除帳戶。帳戶資料的刪除和保留規則請見隱私權政策。',
    },
  },
] satisfies { title: Copy; body: Copy }[];
