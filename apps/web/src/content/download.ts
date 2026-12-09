import type { Copy } from './locale-copy';

export const DOWNLOAD_META: { title: Copy; description: Copy } = {
  title: {
    'zh-CN': '下载 Pressay — Mac、Windows、iPhone 与 Android',
    'en-US': 'Download Pressay — Mac, Windows, iPhone, and Android',
    'zh-TW': '下載 Pressay — Mac、Windows、iPhone 與 Android',
  },
  description: {
    'zh-CN': '下载 Pressay Mac、Windows、iPhone 或 Android 版，免费开始使用。',
    'en-US': 'Download Pressay for Mac, Windows, iPhone, or Android and get started for free.',
    'zh-TW': '下載 Pressay Mac、Windows、iPhone 或 Android 版，免費開始使用。',
  },
};
export const DOWNLOAD_PAGE: {
  eyebrow: Copy;
  heading: Copy;
  accountNote: Copy;
  desktopGroup: Copy;
  mobileGroup: Copy;
  desktopDescription: Copy;
  mobileDescription: Copy;
  mac: Copy;
  windows: Copy;
  ios: Copy;
  iosPending: Copy;
  iosAppStore: Copy;
  iosTestFlight: Copy;
  iosTestFlightNote: Copy;
  harmonyOS: Copy;
  iphoneButton: Copy;
  iphoneBetaButton: Copy;
  androidButton: Copy;
  apkLink: Copy;
  harmonyOSPending: Copy;
  harmonyOSBeta: Copy;
  googlePlay: Copy;
  android: Copy;
  androidPending: Copy;
  scan: Copy;
  scanLabel: Copy;
} = {
  eyebrow: {
    'zh-CN': '免费下载',
    'en-US': 'Download free',
    'zh-TW': '免費下載',
  },
  heading: {
    'zh-CN': '选择您的下载',
    'en-US': 'Choose your download',
    'zh-TW': '選擇您的下載',
  },
  accountNote: {
    'zh-CN': '公开官网无需登录，下载安装包也不需要账户。',
    'en-US': 'The public website needs no account, and neither do installer downloads.',
    'zh-TW': '公開官網不需登入，下載安裝檔也不需帳戶。',
  },
  desktopGroup: { 'zh-CN': '桌面端', 'en-US': 'Desktop', 'zh-TW': '桌面端' },
  mobileGroup: { 'zh-CN': '手机端', 'en-US': 'Mobile', 'zh-TW': '手機端' },
  desktopDescription: {
    'zh-CN': '智能语音听写，将语音转化为各个应用中清晰、精炼的文字。',
    'en-US': 'AI dictation that turns speech into clear, concise writing across your apps.',
    'zh-TW': '智慧語音聽寫，將語音轉化為各個 App 中清晰、精煉的文字。',
  },
  mobileDescription: {
    'zh-CN': '手机上的 AI 语音键盘，输入速度比打字快 6 倍。',
    'en-US': 'An AI voice keyboard for your phone. 6× faster than typing.',
    'zh-TW': '手機上的 AI 語音鍵盤，輸入速度比打字快 6 倍。',
  },
  mac: {
    'zh-CN': '下载 Mac 版',
    'en-US': 'Download for Mac',
    'zh-TW': '下載 Mac 版',
  },
  windows: {
    'zh-CN': '下载 Windows 版',
    'en-US': 'Download for Windows',
    'zh-TW': '下載 Windows 版',
  },
  ios: {
    'zh-CN': '在 App Store 下载',
    'en-US': 'Download on the App Store',
    'zh-TW': '在 App Store 下載',
  },
  iosPending: {
    'zh-CN': 'iPhone 版即将上架',
    'en-US': 'iPhone coming soon',
    'zh-TW': 'iPhone 版即將上架',
  },
  // Apple's badge wording stays in English in every locale.
  iosAppStore: {
    'zh-CN': 'Download on the',
    'en-US': 'Download on the',
    'zh-TW': 'Download on the',
  },
  iosTestFlight: { 'zh-CN': '加入测试版', 'en-US': 'Join the beta on', 'zh-TW': '加入測試版' },
  iosTestFlightNote: {
    'zh-CN':
      'iPhone 版上架 App Store 前，可先通过 TestFlight 安装测试版：需先安装 Apple 的 TestFlight App。测试名额有限，满员后请等待正式上架。',
    'en-US':
      'Until Pressay is on the App Store, you can install the iPhone beta through TestFlight. You will need Apple’s TestFlight app first. Beta spots are limited; if it is full, please wait for the App Store release.',
    'zh-TW':
      'iPhone 版上架 App Store 前，可先透過 TestFlight 安裝測試版：需先安裝 Apple 的 TestFlight App。測試名額有限，額滿後請等待正式上架。',
  },
  harmonyOS: { 'zh-CN': '鸿蒙 HarmonyOS', 'en-US': 'HarmonyOS', 'zh-TW': '鴻蒙 HarmonyOS' },
  iphoneButton: {
    'zh-CN': '下载 iPhone 版',
    'en-US': 'Download for iPhone',
    'zh-TW': '下載 iPhone 版',
  },
  iphoneBetaButton: {
    'zh-CN': '加入 iPhone 测试版',
    'en-US': 'Join the iPhone beta',
    'zh-TW': '加入 iPhone 測試版',
  },
  androidButton: {
    'zh-CN': '下载 Android 版',
    'en-US': 'Download for Android',
    'zh-TW': '下載 Android 版',
  },
  apkLink: {
    'zh-CN': 'APK 直接下载',
    'en-US': 'Android APK',
    'zh-TW': 'APK 直接下載',
  },
  harmonyOSPending: {
    'zh-CN': '鸿蒙版（即将发布）',
    'en-US': 'HarmonyOS (coming soon)',
    'zh-TW': '鴻蒙版（即將發布）',
  },
  harmonyOSBeta: {
    'zh-CN': '加入鸿蒙版测试（HarmonyOS 5 及以上）',
    'en-US': 'Join the HarmonyOS beta (HarmonyOS 5+)',
    'zh-TW': '加入鴻蒙版測試（HarmonyOS 5 以上）',
  },
  googlePlay: { 'zh-CN': 'Google Play', 'en-US': 'Google Play', 'zh-TW': 'Google Play' },
  android: {
    'zh-CN': '直接下载',
    'en-US': 'Direct download',
    'zh-TW': '直接下載',
  },
  androidPending: {
    'zh-CN': '即将推出',
    'en-US': 'Coming soon',
    'zh-TW': '即將推出',
  },
  scan: { 'zh-CN': '手机扫码下载', 'en-US': 'Scan to download', 'zh-TW': '手機掃碼下載' },
  scanLabel: {
    'zh-CN': '下载 Pressay 手机版的二维码',
    'en-US': 'QR code to download Pressay on your phone',
    'zh-TW': '下載 Pressay 手機版的 QR 碼',
  },
};

/** The website entrance only leads to the download page, without any guarantee that the corresponding platform has been launched. */
export const DOWNLOAD_CTA = {
  mac: DOWNLOAD_PAGE.mac,
  windows: DOWNLOAD_PAGE.windows,
  android: DOWNLOAD_PAGE.android,
  ios: {
    'zh-CN': '下载 iPhone 版',
    'en-US': 'Download for iPhone',
    'zh-TW': '下載 iPhone 版',
  },
  generic: {
    'zh-CN': '下载 Pressay',
    'en-US': 'Download Pressay',
    'zh-TW': '下載 Pressay',
  },
};

const copy = (zh: string, en: string, tw: string): Copy => ({
  'zh-CN': zh,
  'en-US': en,
  'zh-TW': tw,
});

/**
 * Common header and footer of the Installation Ready page, following the download completion page of the reference product:
 * One line of text per item, with a title below each item. Steps are presented immediately after the item; "Encountered an issue? Download again" is placed after the steps.
 */
export const INSTALL_READY = {
  eyebrow: copy('感谢下载', 'Thanks for downloading', '感謝下載'),
  heading: copy('只需几步！', 'Just a few steps left!', '只需幾步！'),
  trouble: copy('遇到问题？', 'Not working?', '遇到問題？'),
  retry: copy('重新下载', 'Download again', '重新下載'),
};

/**
 * Explanation of each step: Follow the reference product with a single sentence, without punctuation at the end of the sentence. Use `**…**` to bolden the keywords.
 * `{file}` Replace the actual file name in the user download list. `shot` Points to the interface diagram in install-shot.astro.
 */
export interface InstallStep {
  shot: 'mac-dock' | 'mac-dmg' | 'mac-applications' | 'windows-downloads' | 'windows-setup';
  caption: Copy;
}

export const MAC_READY: { title: Copy; description: Copy; steps: readonly InstallStep[] } = {
  title: copy('开始使用 — Pressay', 'Get started — Pressay', '開始使用 — Pressay'),
  description: copy(
    '打开安装包，把 Pressay 拖入应用程序文件夹，就可以开始了。',
    'Open the disk image, drag Pressay to Applications, and you’re ready to begin.',
    '開啟安裝檔，把 Pressay 拖入應用程式資料夾，就可以開始了。',
  ),
  steps: [
    {
      shot: 'mac-dock',
      caption: copy(
        '从你的**下载**文件夹中打开 **{file}**',
        'Open **{file}** from your **Downloads** folder',
        '從你的**下載項目**資料夾中開啟 **{file}**',
      ),
    },
    {
      shot: 'mac-dmg',
      caption: copy(
        '将 **Pressay 图标**拖入**应用程序**文件夹',
        'Drag the **Pressay icon** into your **Applications** folder',
        '將 **Pressay 圖示**拖入**應用程式**資料夾',
      ),
    },
    {
      shot: 'mac-applications',
      caption: copy(
        '从**应用程序**文件夹中打开 **Pressay**',
        'Open **Pressay** from your **Applications** folder',
        '從**應用程式**資料夾中開啟 **Pressay**',
      ),
    },
  ],
};

export const WINDOWS_READY: { title: Copy; description: Copy; steps: readonly InstallStep[] } = {
  title: copy(
    '开始使用 Windows 版 — Pressay',
    'Get started on Windows — Pressay',
    '開始使用 Windows 版 — Pressay',
  ),
  description: copy(
    '下载 Pressay Windows 版。',
    'Download Pressay for Windows.',
    '下載 Pressay Windows 版。',
  ),
  steps: [
    {
      shot: 'windows-downloads',
      caption: copy(
        '从右上角的**下载**列表中打开 **{file}**',
        'Open **{file}** from the top-right **Downloads** list',
        '從右上角的**下載**清單中開啟 **{file}**',
      ),
    },
    {
      shot: 'windows-setup',
      caption: copy(
        '等待安装完成，点击**完成**后 **Pressay** 会自动打开',
        'Wait for setup to finish, then click **Finish** and **Pressay** opens',
        '等待安裝完成，點選**完成**後 **Pressay** 會自動開啟',
      ),
    },
  ],
};

/**
 * System interface text in the interface diagram: Terms used for the macOS Dock, Finder, and Windows browser in the user's system language, as well as for the installer.
 * The date on the calendar icon is merely decorative, representing the release date of version 1.0.
 */
export const INSTALL_SHOT = {
  downloads: copy('下载', 'Downloads', '下載項目'),
  applications: copy('应用程序', 'Applications', '應用程式'),
  calendarMonth: copy('9月', 'SEP', '9月'),
  browserDownloads: copy('下载', 'Downloads', '下載'),
  openFile: copy('打开文件', 'Open file', '開啟檔案'),
  seeMore: copy('查看更多', 'See more', '查看更多'),
  setup: copy('Pressay 安装', 'Pressay Setup', 'Pressay 安裝'),
  installing: copy('正在安装，请稍候…', 'Installing, please wait…', '正在安裝，請稍候…'),
};
