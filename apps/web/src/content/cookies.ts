import type { LegalPage } from './legal';

export const COOKIES_LABEL = {
  'zh-CN': 'Cookie 政策',
  'en-US': 'Cookie policy',
  'zh-TW': 'Cookie 政策',
} as const;

export const COOKIES: LegalPage = {
  title: {
    'zh-CN': 'Cookie 政策 — Pressay',
    'en-US': 'Cookie policy — Pressay',
    'zh-TW': 'Cookie 政策 — Pressay',
  },
  description: {
    'zh-CN': '了解 Pressay 官网的登录存储、浏览器偏好和访问统计。',
    'en-US':
      'Learn about sign-in storage, browser preferences, and site statistics on Pressay’s website.',
    'zh-TW': '了解 Pressay 官網的登入儲存、瀏覽器偏好和造訪統計。',
  },
  heading: COOKIES_LABEL,
  intro: {
    'zh-CN': [
      '本政策说明 Pressay 官网怎样使用 Cookie 和浏览器存储。基础访问日志及其他数据处理见<a href="{privacyHref}">隐私政策</a>。',
    ],
    'en-US': [
      'This policy explains how the Pressay website uses cookies and browser storage. See the <a href="{privacyHref}">Privacy Policy</a> for basic access logs and other data handling.',
    ],
    'zh-TW': [
      '本政策說明 Pressay 官網如何使用 Cookie 與瀏覽器儲存。基本存取記錄及其他資料處理請見<a href="{privacyHref}">隱私權政策</a>。',
    ],
  },
  sections: [
    {
      id: 'necessary-storage',
      heading: {
        'zh-CN': '登录和浏览器偏好',
        'en-US': 'Sign-in and browser preferences',
        'zh-TW': '登入與瀏覽器偏好',
      },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              '第一方会话 Cookie 用于维持登录。浏览器本地存储会记住你的语言与外观选择。你可以在浏览器设置里清除这些数据。阻止会话 Cookie 可能影响登录。',
            ],
            'en-US': [
              'A first-party session cookie keeps you signed in. Browser storage remembers your language and appearance preferences. You can clear this data in your browser settings. Blocking the session cookie may affect sign-in.',
            ],
            'zh-TW': [
              '第一方工作階段 Cookie 用於維持登入。瀏覽器本機儲存會記住你的語言與外觀選擇。你可以在瀏覽器設定中清除這些資料。封鎖工作階段 Cookie 可能影響登入。',
            ],
          },
        },
      ],
    },
    {
      id: 'website-statistics',
      heading: { 'zh-CN': '官网访问统计', 'en-US': 'Website statistics', 'zh-TW': '官網造訪統計' },
      blocks: [
        {
          kind: 'p',
          body: {
            'zh-CN': [
              '我们只统计页面访问和下载点击的总次数。浏览器只发送计数类别，统计不使用 Cookie、访客标识或账户，也不记录页面地址、访问来源或输入内容。按批次汇总的计数保存在 Pressay 的 AWS 监控服务中。',
              '旧版官网曾使用 PostHog 的美国云服务。申请删除历史分析记录，请联系 {email}。',
            ],
            'en-US': [
              'We count total page views and download clicks. Your browser sends only the type of count. These statistics use no cookies, visitor IDs or accounts and do not record page addresses, referring sites, or what you type. Pressay stores the aggregated counts in its AWS monitoring service.',
              'An earlier version of the website used PostHog’s US cloud service. To request deletion of historical analytics records, contact {email}.',
            ],
            'zh-TW': [
              '我們只統計頁面造訪和下載點擊的總次數。瀏覽器只傳送計數類別，統計不使用 Cookie、訪客識別碼或帳戶，也不記錄頁面網址、造訪來源或輸入內容。分批彙總的計數儲存在 Pressay 的 AWS 監控服務中。',
              '舊版官網曾使用 PostHog 的美國雲端服務。若要申請刪除歷史分析記錄，請聯絡 {email}。',
            ],
          },
        },
      ],
    },
  ],
};
