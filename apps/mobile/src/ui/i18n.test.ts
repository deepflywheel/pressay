import { describe, expect, it } from 'vitest';

import { localized, localizedWebUrl, translate } from './i18n-core';

/**
 * Website deep link (the localization rules).
 *
 * Previously, the root path used a prefixless root path, and the root path is the language gateway: it will make another jump according to the browser language.
 * Users of the simplified interface can click "Privacy Policy" on the English system to be redirected to the English website. The three languages are treated equally with prefixes.
 * This ambiguity doesn't exist. The official product is `format: 'directory'`, and the trailing slash can be omitted in a 301 redirect.
 */
describe('官网深链接', () => {
  it('三种界面语言各自带前缀，没有一种占根路径', () => {
    expect(localizedWebUrl('en-US', '/privacy')).toBe('https://pressay.ai/en/privacy/');
    expect(localizedWebUrl('zh-CN', '/privacy')).toBe('https://pressay.ai/zh-hans/privacy/');
    expect(localizedWebUrl('zh-TW', '/privacy')).toBe('https://pressay.ai/zh-hant/privacy/');
  });

  it('首页也走语言前缀，不落回语言网关', () => {
    expect(localizedWebUrl('zh-CN')).toBe('https://pressay.ai/zh-hans/');
    expect(localizedWebUrl('en-US', '/')).toBe('https://pressay.ai/en/');
    expect(localizedWebUrl('zh-TW', 'download')).toBe('https://pressay.ai/zh-hant/download/');
  });
});

describe('动态本地化', () => {
  it('整条文案带命名占位符，一次格式化，语序由译文决定', () => {
    expect(translate('en-US', '{seconds}s 后重发', { seconds: 42 })).toBe('Resend in 42s');
    expect(translate('zh-TW', '{seconds}s 后重发', { seconds: 42 })).toBe('42 秒後重發');
    expect(translate('zh-CN', '{seconds}s 后重发', { seconds: 42 })).toBe('42s 后重发');
  });

  it('跨模块传递的文案连同取值一起走，不在中途拼成串', () => {
    const copy = localized('mobile.notifications.quota_recovery', { time: '8/26 09:00' });

    expect(translate('en-US', copy)).toBe('Quota used up. Resets 8/26 09:00.');
    expect(translate('zh-TW', copy)).toBe('額度用完了，8/26 09:00 恢復');
  });

  /**
   * This is the main reason this document exists.
   *
   * A missing catalog entry used to trigger fallback patterns such as `^(\d+) 字$`, `^(.+)，你好$`, and `^(\d+)秒$`.
   * These patterns also match ordinary dictation, allowing the UI to rewrite a user's words.
   * The samples below resemble UI copy and must all pass through unchanged.
   */
  it('长得像界面文案的用户内容原样返回', () => {
    const userContent = [
      '30秒',
      '3 字',
      '5分钟',
      '2小时 5分钟',
      '张三，你好',
      '李雷 / 韩梅梅 字',
      '跟随系统（粤语）',
      '本周额度已用完，明天 恢复',
      '请求失败（404）',
      '3 种模式',
      '我们向 客户 发送了 6 位验证码。',
      '会议纪要：三个人分别负责前端、后端和测试。',
      '把 {name} 这种占位符原样念出来也不该被替换。',
    ];
    for (const locale of ['en-US', 'zh-TW', 'zh-CN'] as const) {
      for (const text of userContent) expect(translate(locale, text)).toBe(text);
    }
  });

  it('命中即整体替换，未命中原样返回', () => {
    expect(translate('en-US', '取消')).toBe('Cancel');
    expect(translate('en-US', '这句话不在词典里，原样返回。')).toBe('这句话不在词典里，原样返回。');
  });
});
