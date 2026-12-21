import { CONTACT_EMAIL } from './contact';
import {
  DICTATION_PROCESSING,
  DICTIONARY_RECIPIENTS,
  DICTIONARY_REQUEST,
  SERVICE_EMAILS,
} from './data-processing';
import { FREE_ALLOWANCE } from './free-allowance';
import type { Copy } from './locale-copy';
import { REFUND_TITLE } from './refund';
import { TRUST_COPY } from './trust';

// All locales share the same entries and permanent URL fragments.
export function format(template: string, values: Record<string, string>): string {
  return template.replace(/\{(\w+)\}/gu, (match, key: string) => values[key] ?? match);
}

export interface HelpEntry {
  readonly id: string;
  readonly question: Copy;
  readonly answer: Copy;
  readonly link?: { label: Copy; path: string };
}

export interface HelpCategory {
  readonly id: string;
  readonly title: Copy;
  readonly topic: Copy;
  readonly description: Copy;
  readonly entries: readonly HelpEntry[];
}

export const HELP_META: { title: Copy; description: Copy; heading: Copy; tocLabel: Copy } = {
  title: {
    'zh-CN': '帮助中心 — Pressay',
    'en-US': 'Help center — Pressay',
    'zh-TW': '幫助中心 — Pressay',
  },
  description: {
    'zh-CN': '了解如何安装 Pressay、设置快捷键、切换输入模式和排查常见故障。',
    'en-US': 'Install Pressay, learn its mode shortcuts, and troubleshoot voice input.',
    'zh-TW': '安裝 Pressay、學會模式與快速鍵操作，並排查語音輸入問題。',
  },
  heading: {
    'zh-CN': '我们能帮你什么？',
    'en-US': 'How can we help?',
    'zh-TW': '我們能幫你什麼？',
  },
  tocLabel: {
    'zh-CN': '浏览主题',
    'en-US': 'Browse topics',
    'zh-TW': '瀏覽主題',
  },
};

export const HELP_SEARCH = {
  label: {
    'zh-CN': '搜索帮助中心',
    'en-US': 'Search the help center',
    'zh-TW': '搜尋幫助中心',
  },
  count: {
    'zh-CN': '找到 {count} 个相关问题',
    'en-US': 'Matching questions ({count})',
    'zh-TW': '找到 {count} 個相關問題',
  },
  empty: {
    'zh-CN': '没有找到相关问题，试试其他关键词。',
    'en-US': 'No matches. Try a different keyword.',
    'zh-TW': '找不到相關問題，試試其他關鍵字。',
  },
  shortcuts: {
    'zh-CN': '常用帮助',
    'en-US': 'Quick links',
    'zh-TW': '常用幫助',
  },
  keys: { 'zh-CN': '快捷键', 'en-US': 'Shortcuts', 'zh-TW': '快速鍵' },
  mic: { 'zh-CN': '麦克风', 'en-US': 'Microphone', 'zh-TW': '麥克風' },
  privacy: { 'zh-CN': '语音隐私', 'en-US': 'Voice privacy', 'zh-TW': '語音隱私' },
} satisfies Record<string, Copy>;

/**
 * There are two internal links in one line of the footer, so it cannot be just one `Copy`: separate the link text out.
 * The word order differences are handled by the three segments "before", "between", "after". The link target is derived from `localizedPath`.
 */
export const HELP_FOOTNOTE: {
  before: Copy;
  downloadLabel: Copy;
  between: Copy;
  dataControlsLabel: Copy;
  after: Copy;
} = {
  before: {
    'zh-CN': '安装包与系统要求见',
    'en-US': 'For installers and system requirements, see the ',
    'zh-TW': '安裝檔與系統要求見',
  },
  downloadLabel: {
    'zh-CN': '下载页',
    'en-US': 'download page',
    'zh-TW': '下載頁',
  },
  between: {
    'zh-CN': '，数据边界见',
    'en-US': '. For what leaves your device, see ',
    'zh-TW': '，資料邊界見',
  },
  dataControlsLabel: {
    'zh-CN': '数据控制',
    'en-US': 'data controls',
    'zh-TW': '資料控制',
  },
  after: {
    'zh-CN': '。',
    'en-US': '.',
    'zh-TW': '。',
  },
};

/**
 * Category ID follows the six anchor values from the previous version, without changing the terminology.
 * This page now uses “shortcut” in English, `快捷键` in Simplified Chinese, and `快速鍵` in Traditional Chinese. Keep the existing `#hotkey`
 * It's already a URL fragment sent out; changing it will only cause old links to appear at the top of the page—the wording is promotional, and the anchors are interfaces.
 */
export const HELP_CATEGORIES: readonly HelpCategory[] = [
  {
    id: 'install',
    topic: { 'zh-CN': '安装与设置', 'en-US': 'Setup', 'zh-TW': '安裝與設定' },
    title: {
      'zh-CN': '安装与设置',
      'en-US': 'Install & set up',
      'zh-TW': '安裝與設定',
    },
    description: {
      'zh-CN': '下载安装、登录并完成首次授权。',
      'en-US': 'Download Pressay, sign in and set up permissions.',
      'zh-TW': '下載安裝、登入並完成首次授權。',
    },
    entries: [
      {
        id: 'how-to-install',
        question: {
          'zh-CN': '怎么安装 Pressay？',
          'en-US': 'How do I install Pressay?',
          'zh-TW': '怎麼安裝 Pressay？',
        },
        answer: {
          'zh-CN':
            '在 Mac 上打开 DMG，把 Pressay 拖入「应用程序」。在 Windows 上运行通用安装包，它会自动选择 x64 或 ARM64。首次启动时，按提示授权并测试麦克风和快捷键。手机端请到下载页查看 iPhone、Google Play 和 Android APK 的可用状态。',
          'en-US':
            'On Mac, open the DMG and drag Pressay into Applications. On Windows, run the universal installer. It selects x64 or ARM64 automatically. On first launch, follow the prompts to grant permissions and test your microphone and shortcuts. See the download page for iPhone, Google Play and Android APK availability.',
          'zh-TW':
            '在 Mac 上開啟 DMG，將 Pressay 拖入「應用程式」。在 Windows 上執行通用安裝程式，它會自動選擇 x64 或 ARM64。首次啟動時，依提示授權並測試麥克風和快速鍵。手機版請到下載頁查看 iPhone、Google Play 和 Android APK 的供應狀態。',
        },
        link: {
          label: { 'zh-CN': '下载 Pressay', 'en-US': 'Download Pressay', 'zh-TW': '下載 Pressay' },
          path: '/download/',
        },
      },
      {
        id: 'windows-smartscreen',
        question: {
          'zh-CN': 'Windows 为什么仍可能显示 SmartScreen？',
          'en-US': 'Why can Windows still show SmartScreen?',
          'zh-TW': 'Windows 為什麼仍可能顯示 SmartScreen？',
        },
        answer: {
          'zh-CN':
            '安装包已有公司代码签名，但全新版本仍可能在积累下载信誉前显示提示。请只从 {host} 下载，并核对发布者与下载页提供的 SHA-256。',
          'en-US':
            'The installer carries the company code signature, but a brand-new build can still raise the prompt before it accumulates download reputation. Download only from {host}, and check the publisher and the SHA-256 given on the download page.',
          'zh-TW':
            '安裝程式已有公司程式碼簽章，但全新版本仍可能在累積下載信譽前顯示提示。請只從 {host} 下載，並核對發佈者與下載頁提供的 SHA-256。',
        },
      },
      {
        id: 'no-password',
        question: {
          'zh-CN': '为什么没有密码？',
          'en-US': 'Why don’t I need a password?',
          'zh-TW': '為什麼沒有密碼？',
        },
        answer: {
          'zh-CN':
            'Pressay 支持 Google、Apple 与邮箱验证码登录，无需设置密码。选择邮箱登录时，每次登录收取一次验证码。',
          'en-US':
            'Pressay supports Google, Apple, and one-time email codes, without a password. If you choose email, you receive a code each time you sign in.',
          'zh-TW':
            'Pressay 支援 Google、Apple 與信箱驗證碼登入，無需設定密碼。選擇信箱登入時，每次登入收取一次驗證碼。',
        },
      },
    ],
  },
  {
    id: 'hotkey',
    topic: { 'zh-CN': '模式与快捷键', 'en-US': 'Input modes', 'zh-TW': '模式與快速鍵' },
    title: {
      'zh-CN': '模式与快捷键',
      'en-US': 'Modes and shortcuts',
      'zh-TW': '模式與快速鍵',
    },
    description: {
      'zh-CN':
        '新版 Mac 与 Windows 用独立快捷键选择三种模式；点按开始，再点按结束。移动端仍用一个入口，按有无选中文字区分口述与指令。',
      'en-US':
        'The new Mac and Windows app uses separate shortcuts for three modes. Tap to start and tap again to stop. Mobile keeps one entry: dictation without selected text, commands with it.',
      'zh-TW':
        '新版 Mac 與 Windows 用獨立快速鍵選擇三種模式；點按開始，再點按結束。行動端仍用一個入口，依有無選取文字區分口述與指令。',
    },
    entries: [
      {
        id: 'default-shortcut',
        question: {
          'zh-CN': '默认快捷键',
          'en-US': 'What are the default shortcuts?',
          'zh-TW': '預設快速鍵',
        },
        answer: {
          'zh-CN':
            '新版桌面默认按口述、翻译、指令排序：Mac 是 Fn、Fn + 左 Shift、Fn + Space；Windows 是右 Alt、右 Alt + 右 Shift、右 Alt + Space。可在首页或设置分别改键，以应用当前显示为准。使用 AltGr 的 Windows 键盘布局可能需要改键。',
          'en-US':
            'The new desktop defaults, in dictation, translation, and command order, are Fn, Fn + left Shift, and Fn + Space on Mac; right Alt, right Alt + right Shift, and right Alt + Space on Windows. Change each binding on Home or in Settings; follow the keys shown in your app. Windows layouts using AltGr may need a different binding.',
          'zh-TW':
            '新版桌面預設依口述、翻譯、指令排序：Mac 是 Fn、Fn + 左 Shift、Fn + Space；Windows 是右 Alt、右 Alt + 右 Shift、右 Alt + Space。可在首頁或設定分別改鍵，以 App 目前顯示為準。使用 AltGr 的 Windows 鍵盤配置可能需要改鍵。',
        },
      },
      {
        id: 'hold-to-speak',
        question: {
          'zh-CN': '点按说',
          'en-US': 'Tap to speak',
          'zh-TW': '點按說',
        },
        answer: {
          'zh-CN':
            '点按快捷键开口说，再点按一下结束。Pressay 在你说话时逐句整理，结束后把结果直接写进点按时光标所在的输入框。它只写文字，不替你发送；目标失效或写不进去时，结果复制到剪贴板并留在历史，通知会告诉你，不会写到其他应用。',
          'en-US':
            'Tap the shortcut, speak, and tap again to finish. Pressay refines sentence by sentence while you speak, then inserts the result into the input box your cursor was in when you tapped. It only writes text — it never sends for you. If the target is gone or cannot be written, the result is copied to the clipboard and kept in history, a notice tells you so, and nothing is written into another app.',
          'zh-TW':
            '點按快速鍵開口說，再點按一下結束。Pressay 在你說話時逐句整理，結束後把結果直接寫進點按時游標所在的輸入框。它只寫文字，不替你傳送；目標失效或寫不進去時，結果複製到剪貼簿並留在歷史，通知會告訴你，不會寫到其他應用程式。',
        },
      },
      {
        id: 'select-to-rewrite',
        question: {
          'zh-CN': '说要求：指令模式',
          'en-US': 'Give an instruction: Command Mode',
          'zh-TW': '說要求：指令模式',
        },
        answer: {
          'zh-CN':
            '新版桌面用指令快捷键说出写作要求，无选区可生成正文；有选区可改写、翻译或拟回复。改写替换原选区，拟回复与创作保留素材。另写结果只在可安全输入且无选区的位置写入，否则完整展示供复制；Pressay 不替你发送。选区翻译属于指令用途，与把口述正文写成目标语言的翻译模式不同。',
          'en-US':
            'On the new desktop app, use the command shortcut and say your writing instruction. Create text without a selection, or rewrite, translate, or draft a reply using selected text. Rewrites replace the original selection; replies and new writing preserve the source. New text is inserted only where input is safe and no text is selected; otherwise the full result is offered for copying. Pressay never sends it for you. Translating selected text is a command, distinct from translating spoken text in Translation Mode.',
          'zh-TW':
            '新版桌面用指令快速鍵說出寫作要求，無選取文字可產生正文；有選取文字可改寫、翻譯或擬回覆。改寫取代原選取範圍，擬回覆與創作保留素材。另寫結果只在可安全輸入且無選取文字的位置寫入，否則完整顯示供複製；Pressay 不替你傳送。選取文字翻譯屬於指令用途，與把口述正文寫成目標語言的翻譯模式不同。',
        },
      },
      {
        id: 'rewrite-label',
        question: {
          'zh-CN': '如何选择模式？',
          'en-US': 'How do I choose a mode?',
          'zh-TW': '如何選擇模式？',
        },
        answer: {
          'zh-CN':
            '新版桌面由你按下的模式快捷键决定任务，有无选区不改变模式。口述与翻译把说的话当正文，指令把说的话当要求。移动端仍按有无可读取的选中文字分流；旧版桌面沿用旧入口，三模式需升级到对应新版。',
          'en-US':
            'On the new desktop app, the shortcut you press chooses the mode; selected text does not change it. Dictation and translation treat speech as text to write; commands treat it as instructions. Mobile still uses a readable selection to choose between dictation and commands. Older desktop versions keep the old entry; upgrade to the corresponding new version for three modes.',
          'zh-TW':
            '新版桌面由你按下的模式快速鍵決定任務，有無選取文字不改變模式。口述與翻譯把說的話當正文，指令把說的話當要求。行動端仍依有無可讀取的選取文字分流；舊版桌面沿用舊入口，三模式需升級到對應新版。',
        },
      },
      {
        id: 'rewrite-fallback',
        question: {
          'zh-CN': '指令模式结果写不回去怎么办？',
          'en-US': 'What if Command Mode can’t insert the result?',
          'zh-TW': '指令模式結果寫不回去怎麼辦？',
        },
        answer: {
          'zh-CN':
            '改写前会再次比对原选区；选区改变或目标不可写时不自动替换。另写结果不会覆盖作为素材的选区，无法安全输入时完整显示在通知中供复制，并留在本机历史。指令详情可查看原文、口述要求与结果，受历史保存与删除设置控制。',
          'en-US':
            'Before replacing text, Pressay checks the original selection again. A changed selection or unwritable target prevents automatic replacement. New writing never overwrites the source selection; when safe insertion is unavailable, the full result appears in a notice for copying and stays in local history. Command details can show the source, spoken instruction, and result, subject to your history retention and deletion settings.',
          'zh-TW':
            '改寫前會再次比對原選取範圍；選取文字改變或目標不可寫時不自動取代。另寫結果不會覆蓋作為素材的選取文字，無法安全輸入時完整顯示在通知中供複製，並留在本機歷史。指令詳情可檢視原文、口述要求與結果，受歷史保存與刪除設定控制。',
        },
      },
      {
        id: 'translation-mode',
        question: {
          'zh-CN': '如何使用翻译模式？',
          'en-US': 'How do I use Translation Mode?',
          'zh-TW': '如何使用翻譯模式？',
        },
        answer: {
          'zh-CN':
            '首次点按翻译快捷键会先让你选择目标语言，选好后回到原输入位置开始录音。首页或设置最多管理三种常用目标，录音中可在胶囊上方切换，停止后不能再改本次目标。常用列表和最近选择随账户同步，独立于移动端现有输出语言。翻译失败不会把未翻译的原话当译文自动写入。',
          'en-US':
            'The first translation shortcut opens a language picker; choosing a language returns to your original input location and starts recording. Manage up to three frequent targets on Home or in Settings, and switch above the capsule while recording. Stopping freezes the target for that task. The list and last choice sync with your account, separately from the current mobile output-language setting. A failed translation never inserts untranslated speech as a successful translation.',
          'zh-TW':
            '首次點按翻譯快速鍵會先讓你選擇目標語言，選好後回到原輸入位置開始錄音。首頁或設定最多管理三種常用目標，錄音中可在膠囊上方切換，停止後不能再改本次目標。常用清單和最近選擇隨帳戶同步，獨立於行動端現有輸出語言。翻譯失敗不會把未翻譯的原話當譯文自動寫入。',
        },
      },
      {
        id: 'esc-aborts',
        question: {
          'zh-CN': 'Esc 的作用',
          'en-US': 'What Esc does',
          'zh-TW': 'Esc 的作用',
        },
        answer: {
          'zh-CN':
            'Esc 中止当前口述、翻译或指令任务，不写入目标；没有任务时不启动任何操作。录音中点按任一模式键只结束当前任务，不会切换模式重新解释已说的话。翻译目标选择浮层打开时，Esc 取消选择且不开始录音。',
          'en-US':
            'Esc aborts the current dictation, translation, or command task without inserting text; with no task it starts nothing. During recording, tapping any mode shortcut only stops the current task and never changes how the recorded speech is interpreted. In the translation language picker, Esc cancels without starting a recording.',
          'zh-TW':
            'Esc 中止目前口述、翻譯或指令任務，不寫入目標；沒有任務時不啟動任何操作。錄音中點按任一模式鍵只結束目前任務，不會切換模式重新解讀已說的話。翻譯目標語言浮層開啟時，Esc 取消選擇且不開始錄音。',
        },
      },
    ],
  },
  {
    id: 'troubleshoot',
    topic: { 'zh-CN': '故障排除', 'en-US': 'Fix issues', 'zh-TW': '故障排除' },
    title: {
      'zh-CN': '故障排除',
      'en-US': 'Troubleshooting',
      'zh-TW': '故障排除',
    },
    description: {
      'zh-CN': '快捷键、权限、麦克风与上屏问题。',
      'en-US': 'Shortcuts, permissions, microphone, and insertion.',
      'zh-TW': '快速鍵、權限、麥克風與寫入問題。',
    },
    entries: [
      {
        id: 'shortcut-dead',
        question: {
          'zh-CN': '快捷键没反应',
          'en-US': 'Why doesn’t my shortcut work?',
          'zh-TW': '快速鍵沒反應',
        },
        answer: {
          'zh-CN':
            'Mac 到「系统设置 → 隐私与安全性 → 辅助功能」重新打开 Pressay；Windows 先确认 Pressay 仍在系统托盘运行，再到设置里重新录制快捷键。',
          'en-US':
            'On Mac, re-enable Pressay under System Settings → Privacy & Security → Accessibility. On Windows, first confirm Pressay is still running in the tray, then record the shortcut again in Settings.',
          'zh-TW':
            'Mac 請到「系統設定 → 隱私權與安全性 → 輔助使用」重新開啟 Pressay；Windows 請先確認 Pressay 仍在系統匣執行，再到設定裡重新錄製快速鍵。',
        },
      },
      {
        id: 'silent-microphone',
        question: {
          'zh-CN': '麦克风没有声音',
          'en-US': 'Why is my microphone silent?',
          'zh-TW': '麥克風沒有聲音',
        },
        answer: {
          'zh-CN':
            '先在「设置 → 音频」里换一个输入设备。若波形完全不动，退出可能独占麦克风的视频会议应用后再试。',
          'en-US':
            'First switch the input device under Settings → Audio. If the waveform stays completely flat, quit any video-conferencing app that may be holding the microphone exclusively, then try again.',
          'zh-TW':
            '先在「設定 → 音訊」裡換一個輸入裝置。若波形完全不動，請結束可能獨佔麥克風的視訊會議應用程式後再試。',
        },
      },
      {
        id: 'unsupported-fields',
        question: {
          'zh-CN': '哪些输入框不能使用？',
          'en-US': 'Which fields cannot be used?',
          'zh-TW': '哪些輸入框不能使用？',
        },
        answer: {
          'zh-CN':
            'Pressay 支持大多数标准可编辑输入框。聚焦密码、验证码等安全输入框时，Pressay 不启动语音，也不向其中写入，请使用系统或实体键盘；不提供标准文本写入能力的应用或自绘控件可能无法自动上屏，此时内容复制到剪贴板并留在历史，通知里可以重新复制，不会丢失。',
          'en-US':
            'Pressay supports most standard editable fields. When a secure field such as a password or a verification code has focus, Pressay does not start voice input and does not write into it — use the system keyboard or a physical one. Apps and custom-drawn controls that expose no standard text insertion may not accept an automatic insert; the content is then copied to the clipboard and kept in history, the notice lets you copy it again, and nothing is lost.',
          'zh-TW':
            'Pressay 支援大多數標準可編輯輸入框。聚焦密碼、驗證碼等安全輸入框時，Pressay 不啟動語音，也不向其中寫入，請使用系統或實體鍵盤；不提供標準文字寫入能力的應用程式或自繪控制項可能無法自動寫入，此時內容複製到剪貼簿並留在歷史，通知裡可以重新複製，不會遺失。',
        },
      },
      {
        id: 'missing-after-insert',
        question: {
          'zh-CN': '上屏后目标应用里没有文字',
          'en-US': 'The text never appeared in the target app',
          'zh-TW': '寫入後目標應用程式裡沒有文字',
        },
        answer: {
          'zh-CN':
            '上屏失败时内容会放进剪贴板并留在历史，通知里可以重新复制，不会丢失。重新授予辅助功能权限后即可恢复自动写入。',
          'en-US':
            'When an insert fails, the content is placed on the clipboard and kept in history, and the notice lets you copy it again, so it is never lost. Granting accessibility permission again restores automatic insertion.',
          'zh-TW':
            '寫入失敗時內容會放進剪貼簿並留在歷史，通知裡可以重新複製，不會遺失。重新授予輔助使用權限後即可恢復自動寫入。',
        },
      },
    ],
  },
  {
    id: 'account',
    topic: { 'zh-CN': '账户与权益', 'en-US': 'Account', 'zh-TW': '帳戶與權益' },
    title: {
      'zh-CN': '账户与权益',
      'en-US': 'Account & access',
      'zh-TW': '帳戶與權益',
    },
    description: {
      'zh-CN': '额度、Pro 订阅、退款与数据删除。',
      'en-US': 'Allowances, Pro subscriptions, refunds, and data deletion.',
      'zh-TW': '額度、Pro 訂閱、退款與資料刪除。',
    },
    entries: [
      {
        id: 'weekly-words',
        question: {
          'zh-CN': '每周可以写多少字？',
          'en-US': 'How much can I write each week?',
          'zh-TW': '每週可以寫多少字？',
        },
        answer: {
          'zh-CN': `${FREE_ALLOWANCE['zh-CN']}额度每周一 UTC 00:00 重置。`,
          'en-US': `${FREE_ALLOWANCE['en-US']} The quota resets at 00:00 UTC every Monday.`,
          'zh-TW': `${FREE_ALLOWANCE['zh-TW']}額度於每週一 UTC 00:00 重置。`,
        },
      },
      {
        id: 'buy-pro',
        question: {
          'zh-CN': '如何订阅 Pro？',
          'en-US': 'How do I subscribe to Pro?',
          'zh-TW': '如何訂閱 Pro？',
        },
        answer: {
          'zh-CN':
            '在定价页选择 Pro，确认月付或年付价格后订阅。官网订阅通过 Stripe 自动续订。通过 Apple 或 Google Play 购买时，以商店显示的当地价格为准。',
          'en-US':
            'Choose Pro on the pricing page and confirm the monthly or annual price. Website subscriptions renew automatically through Stripe. Apple and Google Play show local prices in their stores.',
          'zh-TW':
            '在定價頁選擇 Pro，確認月付或年付價格後訂閱。官網訂閱透過 Stripe 自動續訂。透過 Apple 或 Google Play 購買時，以商店顯示的當地價格為準。',
        },
        link: {
          label: { 'zh-CN': '查看定价', 'en-US': 'See pricing', 'zh-TW': '查看定價' },
          path: '/pricing/',
        },
      },
      {
        id: 'cancel-subscription',
        question: {
          'zh-CN': '如何取消自动续订？',
          'en-US': 'How do I cancel my subscription?',
          'zh-TW': '如何取消自動續訂？',
        },
        answer: {
          'zh-CN':
            '官网订阅可在「账单与订阅」中取消。通过 Apple 或 Google Play 购买的订阅，请在原商店取消。取消后，你仍可使用 Pro 到当前付费周期结束。',
          'en-US':
            'For a website subscription, open Billing & subscription to cancel. For an Apple or Google Play purchase, cancel in the original store. Your Pro access continues until the end of the current paid period.',
          'zh-TW':
            '官網訂閱可在「帳單與訂閱」中取消。透過 Apple 或 Google Play 購買的訂閱，請在原商店取消。取消後，你仍可使用 Pro 到目前付費週期結束。',
        },
        link: {
          label: {
            'zh-CN': '账单与订阅',
            'en-US': 'Billing & subscription',
            'zh-TW': '帳單與訂閱',
          },
          path: '/billing-subscription/',
        },
      },
      {
        id: 'request-refund',
        question: {
          'zh-CN': '在哪里申请退款？',
          'en-US': 'Where do I request a refund?',
          'zh-TW': '在哪裡申請退款？',
        },
        answer: {
          'zh-CN':
            '官网购买请按退款政策联系我们。通过 Apple 或 Google Play 购买，请在原商店申请退款。取消订阅不会自动退款。',
          'en-US':
            'For a website purchase, contact us as described in the refund policy. For Apple or Google Play, request a refund from the original store. Cancelling a subscription does not trigger an automatic refund.',
          'zh-TW':
            '官網購買請依退款政策聯絡我們。透過 Apple 或 Google Play 購買，請向原商店申請退款。取消訂閱不會自動退款。',
        },
        link: { label: REFUND_TITLE, path: '/refund/' },
      },
      {
        id: 'service-emails',
        question: {
          'zh-CN': '谁会处理我的验证码和隐私政策更新邮件？',
          'en-US': 'Who sends verification codes and privacy policy notices?',
          'zh-TW': '誰會處理我的驗證碼和隱私權政策更新郵件？',
        },
        answer: SERVICE_EMAILS,
        link: { label: TRUST_COPY.providersLink, path: '/privacy/#third-party-services' },
      },
      {
        id: 'delete-account',
        question: {
          'zh-CN': '怎么删除账户？',
          'en-US': 'How do I delete my account?',
          'zh-TW': '怎麼刪除帳戶？',
        },
        answer: {
          'zh-CN':
            '在官网「账单与订阅」或 Pressay 的「账户设置」中选择「删除账户」。按提示重新验证身份，使用邮箱复验时输入发到当前账户邮箱的验证码，再确认永久删除。只有服务端确认成功后，应用才会清理本地登录状态、历史和个人词典。如果应用无法确认本机数据已清除，可在此设备上选择「重试清理」。',
          'en-US':
            'Choose Delete account in Billing & subscription on the website or under Account Settings in Pressay. Verify your identity and confirm permanent deletion. For email verification, enter the code sent to your current account email. Only after the server confirms success does the app clear the local sign-in state, history, and personal dictionary. If the app cannot confirm that local data was cleared, choose Retry cleanup on that device.',
          'zh-TW':
            '在官網「帳單與訂閱」或 Pressay 的「帳戶設定」中選擇「刪除帳戶」。依提示重新驗證身分，使用信箱驗證時輸入寄到目前帳戶信箱的驗證碼，再確認永久刪除。只有伺服器確認成功後，App 才會清理本機登入狀態、歷史和個人詞典。如果 App 無法確認本機資料已清除，可以在此裝置上選擇「重試清理」。',
        },
      },
    ],
  },
  {
    id: 'faq',
    topic: { 'zh-CN': '常见问题', 'en-US': 'FAQ', 'zh-TW': '常見問題' },
    title: {
      'zh-CN': '常见问题',
      'en-US': 'Common questions',
      'zh-TW': '常見問題',
    },
    description: {
      'zh-CN': '改写、翻译、词典与历史记录。',
      'en-US': 'Rewrite, translate, dictionary, and history.',
      'zh-TW': '改寫、翻譯、詞典與歷史記錄。',
    },
    entries: [
      {
        id: 'edit-vs-dictation',
        question: {
          'zh-CN': '三种桌面模式有什么区别？',
          'en-US': 'How do the three desktop modes differ?',
          'zh-TW': '三種桌面模式有什麼區別？',
        },
        answer: {
          'zh-CN':
            '口述忠实整理你说的正文；翻译将正文整理为所选语言；指令根据要求生成或修改文字，不要求先选中原文。三模式适用于新版桌面。历史保存在当前设备，可查看结果；指令详情还可查看原文与要求，不同步正文。移动端仍保留口述与指令的单入口操作。',
          'en-US':
            'Dictation refines the text you speak; translation writes it in your chosen language; commands create or change text as instructed, without requiring source text. Three modes apply to the new desktop app. History stays on this device, with results and command source and instruction details; content does not sync. Mobile keeps its single entry for dictation and commands.',
          'zh-TW':
            '口述忠實整理你說的正文；翻譯將正文整理為所選語言；指令依要求產生或修改文字，不要求先選取原文。三模式適用於新版桌面。歷史儲存在目前裝置，可檢視結果；指令詳情還可檢視原文與要求，不同步正文。行動端仍保留口述與指令的單入口操作。',
        },
      },
      {
        id: 'text-from-elsewhere',
        question: {
          'zh-CN': '想处理别处的文字怎么办？',
          'en-US': 'Can I work with text from another app?',
          'zh-TW': '想處理別處的文字怎麼辦？',
        },
        answer: {
          'zh-CN':
            '在支持读取选区的应用里选中文字，再用指令快捷键提出写作要求。Pressay 在发起时读取素材，改写前再次比对；不截图，也不保证所有应用都能提供选区。新版桌面读不到选区不会自动切换为口述，无法取得所需素材时不要依赖自动改写。',
          'en-US':
            'Select text in an app that exposes selections, then use the command shortcut and give your writing instruction. Pressay reads the source when you start and checks it again before replacement. It takes no screenshots, and some apps cannot supply selected text. On the new desktop app, a missing selection does not switch to dictation; do not rely on automatic rewriting when the required source cannot be read.',
          'zh-TW':
            '在支援讀取選取文字的 App 裡選取文字，再用指令快速鍵提出寫作要求。Pressay 在發起時讀取素材，改寫前再次比對；不擷取畫面，也不保證所有 App 都能提供選取文字。新版桌面讀不到選取文字不會自動切換為口述，無法取得所需素材時不要依賴自動改寫。',
        },
      },
      {
        id: 'proper-nouns',
        question: {
          'zh-CN': '专有名词总是写错',
          'en-US': 'Proper nouns keep coming out wrong',
          'zh-TW': '專有名詞總是寫錯',
        },
        answer: {
          'zh-CN':
            '把人名、产品名或术语手动加入「个人词典」，识别和整理会优先采用这些写法。普通口述直接写入后，Pressay 也可能把你纠正的词语自动添加到你的词典。词条随账户同步，你可以随时编辑或删除。',
          'en-US':
            'Add names, products, or terms to your personal dictionary so recognition and refinement can use those spellings. Pressay can also add words automatically when you correct a dictation after direct insertion. Your dictionary syncs across devices, and you can edit or delete any term.',
          'zh-TW':
            '把人名、產品名或術語手動加入「個人詞典」，辨識和整理會優先採用這些寫法。一般口述直接寫入後，Pressay 也可能將你更正的詞語自動加入你的詞典。詞條隨帳戶同步，你可以隨時編輯或刪除。',
        },
      },
      {
        id: 'automatic-dictionary',
        question: {
          'zh-CN': '自动添加词条时会发送哪些文字？',
          'en-US': 'What text is sent when Pressay learns a word?',
          'zh-TW': '自動新增詞條時會傳送哪些文字？',
        },
        answer: {
          'zh-CN': DICTIONARY_REQUEST['zh-CN'] + DICTIONARY_RECIPIENTS['zh-CN'],
          'en-US': DICTIONARY_REQUEST['en-US'] + ' ' + DICTIONARY_RECIPIENTS['en-US'],
          'zh-TW': DICTIONARY_REQUEST['zh-TW'] + DICTIONARY_RECIPIENTS['zh-TW'],
        },
        link: {
          label: {
            'zh-CN': '查看观察时机和数据留存说明',
            'en-US': 'See when Pressay checks for edits and how long data is kept',
            'zh-TW': '查看觀察時機和資料保留說明',
          },
          path: '/data-controls/#dictionary-learning',
        },
      },
      {
        id: 'speech-routing',
        question: {
          'zh-CN': '语音识别时，音频会经过 Pressay 服务器吗？',
          'en-US': 'Does dictation audio pass through Pressay’s servers?',
          'zh-TW': '語音辨識時，音訊會經過 Pressay 伺服器嗎？',
        },
        answer: {
          'zh-CN': `不会。你的设备直接把音频发送给语音识别服务商。${DICTATION_PROCESSING['zh-CN']}`,
          'en-US': `No. Your device sends audio directly to the speech recognition provider. ${DICTATION_PROCESSING['en-US']}`,
          'zh-TW': `不會。你的裝置直接將音訊傳給語音辨識服務商。${DICTATION_PROCESSING['zh-TW']}`,
        },
      },
      {
        id: 'stored-speech',
        question: {
          'zh-CN': '会保存我说的话吗？',
          'en-US': 'Is what I say stored?',
          'zh-TW': '會保存我說的話嗎？',
        },
        answer: {
          'zh-CN':
            '口述历史保存在你的设备上，你可以清空历史或选择不保存。服务商各有留存规则，整段录音恢复服务默认保留音频和转写文字。如果你主动向 Pressay 提交反馈，该条记录的本机录音（如有）会一并上传。',
          'en-US':
            'Dictation history stays on your device. You can clear it or turn it off. Providers have their own retention policies. The recovery service keeps full recordings and transcripts by default. If you send feedback to Pressay about an entry with a local recording, the recording is attached.',
          'zh-TW':
            '口述記錄儲存在你的裝置上，你可以清除記錄或選擇不儲存。服務商各有不同的資料保留規則，整段錄音復原服務預設保留音訊和轉錄文字。如果你主動向 Pressay 送出意見回饋，該筆紀錄的本機錄音（如有）會一併上傳。',
        },
        link: { label: TRUST_COPY.viewData, path: '/trust/' },
      },
      {
        id: 'needs-network',
        question: {
          'zh-CN': '需要联网吗？',
          'en-US': 'Does it need an internet connection?',
          'zh-TW': '需要連網嗎？',
        },
        answer: {
          'zh-CN': '需要。识别与整理在云端进行；断网时会明确提示，不会静默丢掉一次录音。',
          'en-US':
            'Yes. Recognition and refinement run in the cloud. If the connection drops, Pressay says so plainly instead of silently discarding a recording.',
          'zh-TW': '需要。辨識與整理在雲端進行；斷線時會明確提示，不會靜默丟掉一次錄音。',
        },
      },
    ],
  },
  {
    id: 'support',
    topic: { 'zh-CN': '联系支持', 'en-US': 'Support', 'zh-TW': '聯絡支援' },
    title: {
      'zh-CN': '联系支持',
      'en-US': 'Contact support',
      'zh-TW': '聯絡支援',
    },
    description: {
      'zh-CN': '问题还没解决？请告诉我们你遇到的情况。',
      'en-US': 'Still stuck? Send us what actually happened.',
      'zh-TW': '問題還沒解決？請告訴我們你遇到的情況。',
    },
    entries: [
      {
        id: 'useful-report',
        question: {
          'zh-CN': '怎样提供有效信息？',
          'en-US': 'What should I include in a support request?',
          'zh-TW': '怎樣提供有效資訊？',
        },
        answer: {
          'zh-CN':
            '请说明你正在使用的应用、按下的快捷键、实际结果与期望结果。不要发送语音正文、验证码或访问凭据。',
          'en-US':
            'Tell us which app you were in, which shortcut you pressed, what actually happened, and what you expected. Do not send dictated text, verification codes, or access credentials.',
          'zh-TW':
            '請說明你正在使用的應用程式、按下的快速鍵、實際結果與期望結果。不要傳送語音正文、驗證碼或存取憑證。',
        },
      },
      {
        id: 'contact',
        question: {
          'zh-CN': '联系方式',
          'en-US': 'Contact',
          'zh-TW': '聯絡方式',
        },
        answer: {
          'zh-CN': CONTACT_EMAIL,
          'en-US': CONTACT_EMAIL,
          'zh-TW': CONTACT_EMAIL,
        },
      },
    ],
  },
];
