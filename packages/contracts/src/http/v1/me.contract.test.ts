import { expect, it } from 'vitest';

import {
  USAGE_STATS_SCHEMA,
  deletionChoices,
  deletionAuthorizationUrl,
  deletionCopy,
} from './me.contract.js';

it('账户统计兼容旧响应，缺少累计口述时长时保留未知，不能补成零', () => {
  const legacy = { totalRuns: 1, totalWords: 45, secondsSaved: 30, averageWordsPerMinute: 89.7 };

  expect(USAGE_STATS_SCHEMA.parse(legacy)).toEqual(legacy);
  expect(USAGE_STATS_SCHEMA.parse({ ...legacy, totalDurationMs: 30_100 })).toEqual({
    ...legacy,
    totalDurationMs: 30_100,
  });
  expect(USAGE_STATS_SCHEMA.parse({ ...legacy, totalDurationMs: 0 }).totalDurationMs).toBe(0);
  for (const totalDurationMs of [-1, 1.5, null, '30100']) {
    expect(USAGE_STATS_SCHEMA.safeParse({ ...legacy, totalDurationMs }).success).toBe(false);
  }
});

it('注销首选本次会话的方式，切换时只列出其他绑定', () => {
  const methods = ['apple', 'google', 'email_otp'] as const;
  const options = { kind: 'options' as const, current: 'google' as const, methods: [...methods] };
  expect(deletionChoices(options, false)).toEqual({ visible: ['google'], canSwitch: true });
  expect(deletionChoices(options, true)).toEqual({
    visible: ['apple', 'email_otp'],
    canSwitch: true,
  });
  expect(deletionChoices({ ...options, current: null }, false)).toEqual({
    visible: methods,
    canSwitch: false,
  });
  expect(deletionChoices({ ...options, methods: ['apple', 'email_otp'] }, false)).toEqual({
    visible: ['apple', 'email_otp'],
    canSwitch: false,
  });
  expect(deletionChoices({ ...options, methods: ['email_otp'] }, false)).toEqual({
    visible: ['email_otp'],
    canSwitch: false,
  });
});

it('注销授权地址须与所选服务和授权路径一致', () => {
  const apple = 'https://appleid.apple.com/auth/authorize?state=x';
  const google = 'https://accounts.google.com/o/oauth2/v2/auth?state=y';
  expect(deletionAuthorizationUrl('apple', apple)).toBe(apple);
  expect(deletionAuthorizationUrl('google', google)).toBe(google);
  for (const url of [
    apple,
    'pressay://auth/browser',
    google.replace('.com/', '.com.example.org/'),
    google.replace('auth?', 'auth/other?'),
  ]) {
    expect(() => deletionAuthorizationUrl('google', url)).toThrow();
  }
});

it('各端语言标记下复验与永久删除使用独立的操作文案', () => {
  for (const locale of ['zh-CN', 'zh-hans']) {
    expect(deletionCopy(locale).label('google')).toBe('使用 Google 验证');
    expect(deletionCopy(locale).remove).toBe('永久删除账户');
  }
  for (const locale of ['zh-TW', 'zh-hant']) {
    expect(deletionCopy(locale).label('apple')).toBe('使用 Apple 驗證');
    expect(deletionCopy(locale).remove).toBe('永久刪除帳戶');
  }
  expect(deletionCopy('en').label('email_otp')).toBe('Send code');
  expect(deletionCopy('en').remove).toBe('Permanently delete account');
});
