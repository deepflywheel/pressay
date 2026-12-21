// Localize only the two screenshot hosts. Settings must retain its English automation labels.
const hosts = {
  'en-US': {
    language: 'en-US',
    messages: 'Messages',
    reminders: 'Reminders',
    list: 'Reminders List',
    create: 'New Reminder',
    title: 'Title',
    actions: ['Date', 'Location'],
    paste: 'Paste',
    selectAll: 'Select All',
  },
  'zh-CN': {
    language: 'zh-Hans',
    messages: '信息',
    reminders: '提醒事项',
    list: '提醒事项列表',
    create: '新提醒事项',
    title: '标题',
    actions: ['日期', '位置'],
    paste: '粘贴',
    selectAll: '全选',
  },
  'zh-TW': {
    language: 'zh-Hant',
    messages: '訊息',
    reminders: '提醒事項',
    list: '提醒事項列表',
    create: '新增提醒事項',
    title: '標題',
    actions: ['日期', '位置'],
    paste: '貼上',
    selectAll: '全選',
  },
};

export function iosScreenshotHost(app) {
  const host = hosts[app];
  if (!host) throw new Error(`未配置系统截图语言：${app}`);
  return {
    ...host,
    args: ['-AppleLanguages', `(${host.language})`, '-AppleLocale', app.replace('-', '_')],
  };
}

export function matchesDraft(field, text) {
  return (element) => field(element) && element.AXValue === text;
}
