import { describe, expect, it } from 'vitest';
import { SPEECH_RUN_CONFIG_SCHEMA } from './speech.js';

const base = { outputLanguage: 'auto', spokenLanguages: [], vocabulary: [] };

describe('语音模式协议', () => {
  it('接受三种实际界面语言，旧客户端可省略，非法语言不得进入成稿', () => {
    expect(SPEECH_RUN_CONFIG_SCHEMA.parse(base)).not.toHaveProperty('displayLocale');
    for (const displayLocale of ['zh-CN', 'zh-TW', 'en-US']) {
      expect(SPEECH_RUN_CONFIG_SCHEMA.parse({ ...base, displayLocale })).toMatchObject({
        displayLocale,
      });
    }

    expect(SPEECH_RUN_CONFIG_SCHEMA.safeParse({ ...base, displayLocale: 'zh' }).success).toBe(
      false,
    );
  });
  it('默认听写模式，接受显式听写与指令模式', () => {
    expect(SPEECH_RUN_CONFIG_SCHEMA.parse(base).mode).toBe('dictation');
    for (const mode of ['dictation', 'command']) {
      expect(SPEECH_RUN_CONFIG_SCHEMA.parse({ ...base, mode }).mode).toBe(mode);
    }
  });
  it('拒绝旧模式名称与旧 action 字段', () => {
    for (const mode of ['dictate', 'edit']) {
      expect(SPEECH_RUN_CONFIG_SCHEMA.safeParse({ ...base, mode }).success).toBe(false);
    }

    expect(SPEECH_RUN_CONFIG_SCHEMA.safeParse({ ...base, action: 'edit' }).success).toBe(false);
  });
});

import { CREATE_CLIENT_EVENT_REQUEST_SCHEMA } from '../http/v1/events.contract.js';
it('三模式事件为兼容增量，拒绝错配、翻译观察和正文上传', () => {
  const event = {
    eventId: '00000000-0000-4000-8000-000000000001',
    name: 'run_editable_inserted',
    mode: 'dictation',
    platform: 'macos',
    clientVersion: '1.3.0',
  };
  const accepts = (extra: object) =>
    CREATE_CLIENT_EVENT_REQUEST_SCHEMA.safeParse({ body: { ...event, ...extra } }).success;

  expect(accepts({})).toBe(true);
  for (const productMode of ['dictation', 'translation', 'command']) {
    expect(
      accepts({ productMode, mode: productMode === 'command' ? 'command' : 'dictation' }),
    ).toBe(true);
  }

  expect(accepts({ productMode: 'translation', mode: 'command' })).toBe(false);
  expect(accepts({ productMode: 'command' })).toBe(false);
  expect(accepts({ productMode: 'translation', dictationObservation: 'unmodified' })).toBe(false);
  expect(accepts({ deliveryIntent: 'replace' })).toBe(false);
  expect(accepts({ mode: 'command', productMode: 'command', deliveryIntent: 'insert' })).toBe(true);
  expect(accepts({ productMode: 'translation', text: '不得上传' })).toBe(false);
});
