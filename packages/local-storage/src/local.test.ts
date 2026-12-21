import { describe, expect, it } from 'vitest';

import { DEFAULT_MY_PREFERENCES, DICTIONARY_FILE_SCHEMA } from '@pressay/contracts';
import { corruptFileName, readLocalContainer } from './container.js';
import {
  ACCOUNT_FILE_SCHEMA,
  KEYBOARD_FILE_SCHEMA,
  MOBILE_DEVICE_FILE_SCHEMA,
  VOCABULARY_FILE_SCHEMA,
} from './files.js';
import {
  compactHistoryLog,
  makeHistoryTombstone,
  mergeHistoryLogs,
  parseHistoryLog,
} from './history.js';
import { accountDirectoryName } from './paths.js';

const entry = (id: string, createdAt: string, text = id) =>
  JSON.stringify({
    id,
    status: 'inserted',
    text,
    appName: null,
    detectedLanguage: null,
    durationMs: 1,
    wordCount: 1,
    createdAt,
  });

describe('storage 容器级读取', () => {
  it('键盘注入词表逐行容错，一条坏记录不能抹掉其余有效词', () => {
    const term = { word: '星澜', heardAs: ['星蓝'] };
    const read = readLocalContainer(
      JSON.stringify({ vocabulary: [term, null, { word: 42 }] }),
      'object',
      VOCABULARY_FILE_SCHEMA,
    );

    expect(read).toEqual({ kind: 'ok', value: { vocabulary: [term] } });
  });

  it('顶层类型不对即容器损坏，不得被 schema 吞成空值', () => {
    expect(readLocalContainer('{"a":1}', 'array', DICTIONARY_FILE_SCHEMA).kind).toBe('corrupt');
    expect(readLocalContainer('[1,2]', 'object', DICTIONARY_FILE_SCHEMA).kind).toBe('corrupt');
    expect(readLocalContainer('not json', 'object', MOBILE_DEVICE_FILE_SCHEMA).kind).toBe(
      'corrupt',
    );
    expect(readLocalContainer(null, 'object', MOBILE_DEVICE_FILE_SCHEMA).kind).toBe('absent');
  });

  it('移动与键盘文件同样按字段取默认', () => {
    expect(MOBILE_DEVICE_FILE_SCHEMA.parse({ keyboards: 'x', onboardingStep: -1 })).toMatchObject({
      keyboards: [],
      onboardingStep: 0,
      localeOverride: null,
      quotaNoticeAcknowledgment: null,
    });
    expect(KEYBOARD_FILE_SCHEMA.parse({ voiceKeyHintSeen: 'x' })).toMatchObject({
      voiceKeyHintSeen: false,
      fullAccessGranted: null,
    });
  });

  it('额度提示确认只接受可恢复的周期与档位，坏字段局部回退', () => {
    expect(
      MOBILE_DEVICE_FILE_SCHEMA.parse({
        quotaNoticeAcknowledgment: { periodEndsAt: 'bad', level: 'critical' },
      }).quotaNoticeAcknowledgment,
    ).toBeNull();
  });

  it('隔离文件名三端同一个拼法', () => {
    expect(corruptFileName('device.json', new Date('2026-08-23T01:02:03.004Z'))).toBe(
      'device.json.corrupt-2026-08-23T01-02-03-004Z',
    );
    expect(accountDirectoryName('a/b c')).toBe('a%2Fb%20c');
  });
});

describe('storage 历史合并', () => {
  it('墓碑压过同 id，按 createdAt 降序，保留期过滤', () => {
    const app = [
      entry('a', '2026-08-20T00:00:00Z'),
      JSON.stringify(makeHistoryTombstone('b', '2026-08-21T00:00:00Z')),
    ].join('\n');
    const keyboard = [entry('b', '2026-08-22T00:00:00Z'), entry('c', '2026-08-01T00:00:00Z')].join(
      '\n',
    );
    const merged = mergeHistoryLogs([app, keyboard], '7d', Date.parse('2026-08-23T00:00:00Z'));

    expect(merged.map((item) => item.id)).toEqual(['a']);
    expect(
      mergeHistoryLogs([app, keyboard], 'forever', Date.parse('2026-08-23T00:00:00Z')).map(
        (item) => item.id,
      ),
    ).toEqual(['a', 'c']);
    expect(mergeHistoryLogs([app, keyboard], 'none')).toEqual([]);
  });

  it('压缩只丢过期行，坏行与墓碑原样写回；无变化时不重写', () => {
    const text = [
      entry('a', '2026-08-22T00:00:00Z'),
      '{"half',
      entry('old', '2026-01-01T00:00:00Z'),
    ].join('\n');
    const now = Date.parse('2026-08-23T00:00:00Z');
    const compacted = compactHistoryLog(text, '7d', now);

    expect(compacted.changed).toBe(true);
    expect(compacted.text.split('\n').filter(Boolean)).toHaveLength(2);
    expect(compacted.text).toContain('{"half');
    const again = compactHistoryLog(compacted.text, '7d', now);

    expect(again.changed).toBe(false);
    expect(compactHistoryLog(text, 'none', now)).toEqual({ changed: true, text: '' });
  });

  it('同编号的损坏行即使带删除时间也不会抹去原记录，压缩仍保留原始坏行', () => {
    const date = '2026-08-22T00:00:00Z';
    for (const extra of [{ status: 'future' }, { createdAt: date }]) {
      const bad = JSON.stringify({ id: 'a', deletedAt: date, ...extra });
      const source = [entry('a', date), entry('expired', '2020-01-01T00:00:00Z'), bad].join('\n');
      const parsed = parseHistoryLog(source);
      expect(parsed.at(-1)).toEqual({ kind: 'unreadable', raw: bad });
      const now = Date.parse(date);
      expect(mergeHistoryLogs([parsed], '1d', now).map((row) => row.id)).toEqual(['a']);
      expect(compactHistoryLog(source, '1d', now).text).toContain(bad);
      expect(
        mergeHistoryLogs([parsed, JSON.stringify({ id: 'a', deletedAt: date })], 'forever').map(
          (row) => row.id,
        ),
      ).toEqual(['expired']);
    }
  });

  it('未知字段不让整行判为损坏', () => {
    const lines = parseHistoryLog(
      `${entry('a', '2026-08-22T00:00:00Z').replace('}', ',"future":1}')}\n`,
    );

    expect(lines[0]?.kind).toBe('entry');
  });
});

it('历史兼容旧行与坏录音关联，合法UUID在日志往返中保持独立于历史ID', () => {
  const original = JSON.parse(entry('server-run', '2026-08-22T00:00:00Z')) as Record<
    string,
    unknown
  >;
  const recordingId = 'e6bbd828-d4af-44b3-b54e-2c769705ecad';
  for (const value of [undefined, 'bad/path', recordingId]) {
    const merged = mergeHistoryLogs(
      [JSON.stringify({ ...original, recordingId: value })],
      'forever',
    );
    expect(merged).toHaveLength(1);
    expect(merged[0]?.recordingId).toBe(value === recordingId ? recordingId : undefined);
    expect(merged[0]?.id).toBe('server-run');
    expect(merged[0]?.text).toBe(original.text);
  }
});

it('[pressay-rf-2026-11-03-3] 旧账户缓存、待同步补丁和桌面目标统一归并且反复读取稳定', () => {
  for (const [legacy, region] of [
    ['en', 'en-US'],
    ['es', 'es-ES'],
    ['fr', 'fr-FR'],
    ['zh', 'zh-CN'],
  ]) {
    const account = ACCOUNT_FILE_SCHEMA.parse({
      user: {
        id: '12345678-1234-4234-8234-123456789abc',
        email: 'dev@example.test',
        createdAt: '2026-11-03T00:00:00Z',
      },
      preferences: {
        ...DEFAULT_MY_PREFERENCES,
        outputLanguage: legacy,
        spokenLanguages: ['en', 'zh'],
      },
      pendingPatch: { outputLanguage: legacy },
      futureField: 42,
    });
    expect(account.preferences).toMatchObject({
      outputLanguage: region,
      spokenLanguages: ['en', 'zh'],
      historyRetention: 'forever',
    });
    expect(account.pendingPatch).toEqual({ outputLanguage: region });
    expect(account.futureField).toBe(42);
    expect(ACCOUNT_FILE_SCHEMA.parse(JSON.parse(JSON.stringify(account)))).toEqual(account);
    const translated = ACCOUNT_FILE_SCHEMA.parse({
      ...account,
      preferences: { ...account.preferences, translationLanguages: [legacy] },
    });
    expect(translated.preferences?.translationLanguages).toEqual([region]);
    expect(translated.preferences).not.toHaveProperty('translationLanguage');
  }
});

it('restores punctuation from account cache and defaults older or invalid entries independently', () => {
  const user = {
    id: '12345678-1234-4234-8234-123456789abc',
    email: 'dev@example.test',
    createdAt: '2026-11-03T00:00:00Z',
  };
  for (const punctuationStyle of [undefined, 'unknown', 'full', 'omitFinalPeriod'] as const) {
    const cached = JSON.stringify({
      user,
      preferences: { ...DEFAULT_MY_PREFERENCES, spokenLanguages: ['en'], punctuationStyle },
      pendingPatch: { punctuationStyle: 'full' },
    });
    const account = ACCOUNT_FILE_SCHEMA.parse(JSON.parse(cached));
    expect(account.preferences).toMatchObject({
      spokenLanguages: ['en'],
      punctuationStyle:
        punctuationStyle === 'unknown' || !punctuationStyle ? 'smart' : punctuationStyle,
    });
    expect(account.pendingPatch).toEqual({ punctuationStyle: 'full' });
  }
});
