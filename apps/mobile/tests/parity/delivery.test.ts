import { URL } from 'node:url';
import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { SPEECH_FALLBACK, speechTerminalTimeoutMs } from '@pressay/contracts';
import { fallbackStatus } from '../../harmony/entry/src/main/ets/generated/PressayHistoryFormat.generated';
import { TEXT } from '../../harmony/entry/src/main/ets/ime/notifications/KeyboardMessages';
import {
  receiptText,
  reviewKey,
} from '../../harmony/entry/src/main/ets/ime/delivery/DeliveryReceipt';

const source = (path: string) => readFileSync(new URL('../../' + path, import.meta.url), 'utf8');
const keys = {
  copied: 'delivery_copied',
  copyFailed: 'delivery_copy_failed',
  copyResult: 'action_copy_result',
  backupSlow: 'quota_backup_slow',
  check_translation: 'check_translation',
  check_raw: 'check_raw',
  check_dictation: 'check_dictation',
};

it.each([
  ['en-US', 'en', 'values'],
  ['zh-CN', 'zh-Hans', 'values-zh-rCN'],
  ['zh-TW', 'zh-Hant', 'values-zh-rTW'],
])('uses the same delivery messages on all keyboards in %s', (locale, folder, values) => {
  const ios = source('ios/PressayKeyboard/' + folder + '.lproj/Localizable.strings');
  const android = source('android/app/src/main/res/' + values + '/strings.xml');
  for (const [name, key] of Object.entries(keys)) {
    const value = TEXT[name][locale];
    expect(value).toBeTruthy();
    expect(ios).toContain(
      '"' + (name === 'copyResult' ? 'copy_result_action' : key) + '" = "' + value + '";',
    );
    expect(android).toContain('<string name="' + key + '">' + value + '</string>');
  }
});

it('checks every notice translation and substitution parameter', () => {
  for (const [name, entries] of Object.entries(TEXT)) {
    const slots = (text: string) => text.match(/\{\w+\}/gu)?.sort() ?? [];
    for (const lang of ['en-US', 'zh-CN', 'zh-TW']) {
      expect(entries[lang], name).toBeTruthy();
      expect(slots(entries[lang]), name).toEqual(slots(entries['en-US']));
    }
  }
});

it.each([
  ['translation', 'formatted', 'check_translation'],
  ['dictation', 'raw_recovery', 'check_raw'],
  ['dictation', 'formatted', 'check_dictation'],
])(
  'combines %s %s review and copy outcomes without including result text',
  (mode, quality, key) => {
    expect(reviewKey(mode, quality, false)).toBeNull();
    expect(reviewKey(mode, quality, true)).toBe(key);
    for (const copied of [true, false]) {
      expect(receiptText(copied, key, (k) => k)).toBe(
        key + '\n' + (copied ? 'copied' : 'copyFailed'),
      );
    }
  },
);

it('keeps the notice clock separate from recovery and terminal budgets', () => {
  expect(fallbackStatus(true)).toBe('copied');
  expect(fallbackStatus(false)).toBe('failed');
  expect(SPEECH_FALLBACK.waitNoticeMs).toBe(2000);
  expect(SPEECH_FALLBACK.reviewNoticeMs).toBe(5000);
  expect(speechTerminalTimeoutMs(false)).toBe(20000);
  expect(speechTerminalTimeoutMs(true)).toBe(8000);
});
