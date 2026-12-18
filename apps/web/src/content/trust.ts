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
    'zh-CN': '按你使用的功能，查看发送内容、接收方和留存方式。',
    'en-US': 'See what is sent, who receives it, and what is kept for each feature.',
    'zh-TW': '依你使用的功能，查看傳送內容、接收方和保留方式。',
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
      'en-US': 'Audio goes to the speech provider',
      'zh-TW': '語音直接傳給辨識服務商',
    },
    body: {
      'zh-CN': '识别时，音频从你的设备直接发送给语音识别服务商，不经过 Pressay 服务器。',
      'en-US':
        'Your device sends dictation audio directly to the speech recognition provider. The audio bypasses Pressay’s servers.',
      'zh-TW': '語音辨識時，你的裝置直接將音訊傳給語音辨識服務商，不經過 Pressay 伺服器。',
    },
  },
  {
    title: {
      'zh-CN': '文字由 Pressay 在云端整理',
      'en-US': 'Pressay refines the text in the cloud',
      'zh-TW': '文字由 Pressay 在雲端整理',
    },
    body: {
      'zh-CN': 'Pressay 和文字处理服务商会收到转写后的文字，以及本次任务所需的上下文。',
      'en-US':
        'Pressay and its text processing providers receive the transcript and the context needed for your request.',
      'zh-TW': 'Pressay 和文字處理服務商會收到轉錄後的文字，以及這次任務所需的上下文。',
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
      'zh-CN': '音频由设备直接发送给语音识别服务',
      'en-US': 'Your device sends audio straight to the speech recognition service.',
      'zh-TW': '音訊由裝置直接傳送給語音辨識服務',
    },
    sent: {
      'zh-CN': '本次口述的实时音频和用于识别的词典词条。',
      'en-US': 'Live audio and dictionary entries used for recognition.',
      'zh-TW': '這次口述的即時音訊和用於辨識的詞典條目。',
    },
    recipient: {
      'zh-CN': '语音设置中当前使用的识别服务。',
      'en-US': 'The recognition service currently selected in your speech settings.',
      'zh-TW': '語音設定中目前使用的辨識服務。',
    },
    retention: {
      'zh-CN': '桌面录音按本机历史设置保存。识别服务的留存见其隐私政策。',
      'en-US':
        'Desktop recordings follow your local history settings. See the recognition service’s privacy policy for its retention practices.',
      'zh-TW': '桌面錄音依本機歷史紀錄設定保存。辨識服務的保留方式請見其隱私權政策。',
    },
  },
  {
    title: { 'zh-CN': '整段录音恢复', 'en-US': 'Full-recording recovery', 'zh-TW': '整段錄音復原' },
    summary: {
      'zh-CN': '自动或手动恢复文字时，可能发送整段录音',
      'en-US': 'Automatic or manual recovery may send the full recording.',
      'zh-TW': '自動或手動復原文字時，可能傳送整段錄音',
    },
    sent: {
      'zh-CN': '最长 9 分钟的整段录音及词典词条。',
      'en-US': 'The full recording, up to 9 minutes, and dictionary entries.',
      'zh-TW': '最長 9 分鐘的整段錄音及詞典條目。',
    },
    recipient: {
      'zh-CN': '设备直接发送给 ElevenLabs。',
      'en-US': 'Your device sends it directly to ElevenLabs.',
      'zh-TW': '裝置直接傳送給 ElevenLabs。',
    },
    retention: {
      'zh-CN': '该服务默认保留音频和转录。',
      'en-US': 'The service retains audio and transcripts by default.',
      'zh-TW': '該服務預設保留音訊和轉錄。',
    },
  },
  {
    title: {
      'zh-CN': '文字整理与指令',
      'en-US': 'Text refinement and commands',
      'zh-TW': '文字整理與指令',
    },
    summary: {
      'zh-CN': '按任务发送转录文字、上下文或你选中的文字',
      'en-US': 'The request may include transcribed text, context, or text you selected.',
      'zh-TW': '依任務傳送轉錄文字、上下文或你選取的文字',
    },
    sent: {
      'zh-CN': '完成任务所需的转录文字、词典词条和上下文。使用指令时，也可能包含你选中的文字。',
      'en-US':
        'The transcript, dictionary entries, and context needed for the task. A command may also include text you selected.',
      'zh-TW': '完成任務所需的轉錄文字、詞典條目和上下文。使用指令時，也可能包含你選取的文字。',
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
