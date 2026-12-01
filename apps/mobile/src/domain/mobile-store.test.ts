import { DEFAULT_MY_PREFERENCES } from '@pressay/contracts';
import {
  ACCOUNT_FILE_SCHEMA,
  AUTH_FILE_SCHEMA,
  MOBILE_DEVICE_FILE_SCHEMA,
  compactHistoryLog,
  corruptFileName,
  makeHistoryTombstone,
  mergeHistoryLogs,
  parseHistoryLog,
  readLocalContainer,
  type AccountFile,
  type HistoryEntry,
} from '@pressay/local-storage';
import { describe, expect, it } from 'vitest';

import { KEYBOARD_CATALOG, VOICE_KEYBOARD } from './keyboard-catalog';
import {
  catalogKeyboardIds,
  defaultDeviceState,
  parseDeviceFile,
  readPendingPatch,
  reconcileKeyboardsWithCatalog,
  resolveDisplayLocale,
  withPendingPatch,
} from './mobile-store';

/**
 * Mobile reading rules.
 * The file shape and merging logic are part of the contract package; what is asserted here is the way they are connected on the mobile side:
 * Container-level decision-making is performed via `readLocalContainer`. Keyboard row-level parsing, interface language parsing chain, and pending re-sending patches are local processes.
 */

function entry(id: string, createdAt: string, text = id): HistoryEntry {
  return {
    id,
    status: 'inserted',
    text,
    appName: null,
    detectedLanguage: null,
    durationMs: 1,
    wordCount: 1,
    createdAt,
  };
}

const lines = (...items: unknown[]): string =>
  items.map((item) => JSON.stringify(item)).join('\n') + '\n';
const USER_ID = '6f1f2a4e-0c7b-4c2f-9a61-2d6c1f1e8b10';

function readDevice(text: string | null) {
  return readLocalContainer(text, 'object', MOBILE_DEVICE_FILE_SCHEMA);
}

describe('device.json（按字段取默认，未知字段透传）', () => {
  it('一个字段坏了只有它回默认，其余原样保留', () => {
    const read = readDevice(
      JSON.stringify({
        localeOverride: 'zh-TW',
        onboardingStep: 'three',
        keyboardHaptics: false,
        desktopBannerDismissed: true,
      }),
    );

    expect(read.kind).toBe('ok');
    if (read.kind !== 'ok') return;
    const { device } = parseDeviceFile(read.value);

    expect(device.localeOverride).toBe('zh-TW');
    expect(device.onboardingStep).toBe(0);
    expect(device.keyboardHaptics).toBe(false);
    expect(device.desktopBannerDismissed).toBe(true);
  });

  it('未知字段透传，当前写者整份重写时不覆盖不属于自己的字段', () => {
    const read = readDevice(JSON.stringify({ keyboardHaptics: false, futureField: { nested: 1 } }));

    expect(read.kind).toBe('ok');
    if (read.kind !== 'ok') return;
    const { device } = parseDeviceFile(read.value);
    const rewritten = JSON.parse(JSON.stringify({ ...device, keyboardHaptics: true })) as Record<
      string,
      unknown
    >;

    expect(rewritten.futureField).toEqual({ nested: 1 });
    expect(rewritten.keyboardHaptics).toBe(true);
  });

  it('只有顶层类型错或不是 JSON 才算容器损坏；文件不存在是 absent', () => {
    expect(readDevice('[1,2,3]').kind).toBe('corrupt');
    expect(readDevice('{"keyboards": 5').kind).toBe('corrupt');
    expect(readDevice('"string"').kind).toBe('corrupt');
    expect(readDevice(null).kind).toBe('absent');
    // Even if all fields are bad, the container is not damaged: each field returns to the default state.
    expect(readDevice('{"keyboards":"x","onboardingStep":-4,"localeOverride":"fr"}').kind).toBe(
      'ok',
    );
  });

  it('隔离副本名三端同拼法', () => {
    expect(corruptFileName('device.json', new Date('2026-08-23T01:02:03.004Z'))).toBe(
      'device.json.corrupt-2026-08-23T01-02-03-004Z',
    );
  });

  it('设备文件里不再有账户偏好与旁路布尔', () => {
    const shape = Object.keys(MOBILE_DEVICE_FILE_SCHEMA.shape);
    for (const gone of [
      'locale',
      'localeManuallySelected',
      'spokenLanguages',
      'spokenLanguagesInitialized',
      'translateTargets',
      'languageVariants',
      'historyRetention',
      'onboardingCompleted',
      'survey',
      'notificationPromptDismissed',
    ]) {
      expect(shape).not.toContain(gone);
    }

    expect(shape).toEqual(
      expect.arrayContaining([
        'localeOverride',
        'onboardingStep',
        'keyboardHaptics',
        'keyboards',
        'keyboardsOptedOut',
        'knownKeyboardIds',
        'desktopBannerDismissed',
      ]),
    );
  });
});

describe('auth.json（只有会话与 userId）', () => {
  it('两个字段齐全即登录态；身份与偏好不在里面', () => {
    const read = readLocalContainer(
      JSON.stringify({
        session: { accessToken: 'a'.repeat(43), expiresAt: '2026-08-30T00:00:00.000Z' },
        userId: USER_ID,
      }),
      'object',
      AUTH_FILE_SCHEMA,
    );

    expect(read.kind).toBe('ok');
    if (read.kind !== 'ok') return;

    expect(Object.keys(read.value).sort()).toEqual(['session', 'userId']);
    expect(Object.keys(AUTH_FILE_SCHEMA.shape).sort()).toEqual(['session', 'userId']);
  });

  it('缺任一字段就是读不出来（调用方直接删文件，不隔离）', () => {
    expect(
      readLocalContainer(JSON.stringify({ userId: USER_ID }), 'object', AUTH_FILE_SCHEMA).kind,
    ).toBe('corrupt');
    expect(
      readLocalContainer(
        JSON.stringify({
          session: { accessToken: 'short', expiresAt: '2026-08-30T00:00:00.000Z' },
          userId: USER_ID,
        }),
        'object',
        AUTH_FILE_SCHEMA,
      ).kind,
    ).toBe('corrupt');
  });
});

describe('account.json 待重发补丁', () => {
  const account: AccountFile = {
    user: { id: USER_ID, email: 'owner@example.com', createdAt: '2026-07-20T00:00:00.000Z' },
    preferences: DEFAULT_MY_PREFERENCES,
  };

  it('pendingPatch 经 passthrough 落盘、读回；空补丁不留字段', () => {
    const json = JSON.stringify(
      withPendingPatch(account, { historyRetention: '7d', locale: null }),
    );
    const read = readLocalContainer(json, 'object', ACCOUNT_FILE_SCHEMA);

    expect(read.kind).toBe('ok');
    if (read.kind !== 'ok') return;

    expect(readPendingPatch(read.value)).toEqual({ historyRetention: '7d', locale: null });
    expect(JSON.parse(JSON.stringify(withPendingPatch(read.value, {})))).not.toHaveProperty(
      'pendingPatch',
    );
  });

  it('读不出来的补丁整份作废，不让账户缓存跟着坏', () => {
    expect(readPendingPatch({ ...account, pendingPatch: 'nope' } as AccountFile)).toEqual({});
    expect(
      readPendingPatch({
        ...account,
        pendingPatch: { historyRetention: '2d' },
      } as unknown as AccountFile),
    ).toEqual({});
    expect(readPendingPatch(null)).toEqual({});
  });

  it('登录建档只写身份：`preferences` 缺失的缓存读得出来，补丁照常读写', () => {
    const identityOnly: AccountFile = { user: account.user };
    const json = JSON.stringify(withPendingPatch(identityOnly, { locale: 'zh-CN' }));
    const read = readLocalContainer(json, 'object', ACCOUNT_FILE_SCHEMA);

    expect(read.kind).toBe('ok');
    if (read.kind !== 'ok') return;

    expect(read.value.preferences).toBeUndefined();
    expect(readPendingPatch(read.value)).toEqual({ locale: 'zh-CN' });
  });
});

describe('界面语言解析链（localeOverride ?? account.locale ?? 系统）', () => {
  const withLocale = (locale: 'zh-CN' | 'zh-TW' | 'en-US' | null) => ({
    preferences: { ...DEFAULT_MY_PREFERENCES, locale },
  });

  it('本机覆盖优先，其次账户显式语言，最后系统归一化', () => {
    expect(resolveDisplayLocale({ localeOverride: 'zh-TW' }, withLocale('en-US'), 'zh-CN')).toBe(
      'zh-TW',
    );
    expect(resolveDisplayLocale({ localeOverride: null }, withLocale('en-US'), 'zh-CN')).toBe(
      'en-US',
    );
    expect(resolveDisplayLocale({ localeOverride: null }, withLocale(null), 'zh-Hant-TW')).toBe(
      'zh-TW',
    );
    expect(resolveDisplayLocale({ localeOverride: null }, null, 'en-GB')).toBe('en-US');
    expect(resolveDisplayLocale({ localeOverride: null }, null, 'fr-FR')).toBe('en-US');
    // `preferences` The absence of information (only identity is recorded during registration) is equivalent to the account not having explicit language: it is normalized within the system.
    expect(resolveDisplayLocale({ localeOverride: null }, {}, 'zh-Hans-CN')).toBe('zh-CN');
  });
});

describe('键盘列表按行解析', () => {
  const english = KEYBOARD_CATALOG[0].entry;

  it('未知 id 只丢那一行并报出来，不清空整表、不回落默认表', () => {
    const { device, rejectedKeyboardIds } = parseDeviceFile(
      MOBILE_DEVICE_FILE_SCHEMA.parse({
        keyboards: [
          VOICE_KEYBOARD,
          { type: 'ime', id: 'ime:ja-JP:kana', language: 'ja', locale: 'ja-JP', layout: 'kana' },
          english,
          { type: 'unknown', id: 'x' },
          'garbage',
        ],
      }),
    );

    expect(device.keyboards.map((item) => item.id)).toEqual(['voice', english.id]);
    expect(rejectedKeyboardIds).toEqual(['ime:ja-JP:kana', 'x', '(malformed)']);
  });

  it('已从目录删除的九宫格行在读取时丢弃并报出，其余行保持原序', () => {
    // The nine-square key surface has never been implemented. Selecting it will only result in the full key pinyin. The entire section has been removed from the directory;
    // This line may still be present in the old version of the device file.
    const pinyin = KEYBOARD_CATALOG[1].entry;
    const { device, rejectedKeyboardIds } = parseDeviceFile(
      MOBILE_DEVICE_FILE_SCHEMA.parse({
        keyboards: [
          VOICE_KEYBOARD,
          english,
          pinyin,
          {
            type: 'ime',
            id: 'ime:zh-CN:pinyin-9key',
            language: 'zh',
            locale: 'zh-CN',
            layout: 'pinyin-9key',
          },
        ],
      }),
    );

    expect(device.keyboards.map((item) => item.id)).toEqual(['voice', english.id, pinyin.id]);
    expect(rejectedKeyboardIds).toEqual(['ime:zh-CN:pinyin-9key']);
    expect(catalogKeyboardIds()).not.toContain('ime:zh-CN:pinyin-9key');
  });

  it('重复 id 只认第一行', () => {
    const { device } = parseDeviceFile(
      MOBILE_DEVICE_FILE_SCHEMA.parse({ keyboards: [english, english, VOICE_KEYBOARD] }),
    );

    expect(device.keyboards.map((item) => item.id)).toEqual([english.id, 'voice']);
  });

  it('历史的直写面与编辑区面原位收敛为唯一语音面，不重复', () => {
    const { device, rejectedKeyboardIds } = parseDeviceFile(
      MOBILE_DEVICE_FILE_SCHEMA.parse({
        keyboards: [
          english,
          { type: 'voice', id: 'voice-direct' },
          { type: 'voice', id: 'voice-composer' },
        ],
      }),
    );

    expect(device.keyboards.map((item) => item.id)).toEqual([english.id, 'voice']);
    expect(rejectedKeyboardIds).toEqual(['voice']);
  });
});

describe('升级追加', () => {
  it('全新设备启用直写面与编辑区面，并把整个目录记为已知', () => {
    const fresh = defaultDeviceState();

    expect(fresh.keyboards).toEqual([VOICE_KEYBOARD]);
    expect(fresh.knownKeyboardIds).toEqual(catalogKeyboardIds());
    expect(reconcileKeyboardsWithCatalog(fresh)).toBe(fresh);
  });

  it('目录里有、已知集合里没有的 id 只记入已知、不自动启用：目录一次加几十个语言，不能塞进老用户的切换条', () => {
    const english = KEYBOARD_CATALOG[0].entry;
    const device = {
      ...defaultDeviceState(),
      keyboards: [VOICE_KEYBOARD, english],
      knownKeyboardIds: [english.id],
    };
    const upgraded = reconcileKeyboardsWithCatalog(device);

    expect(upgraded.keyboards).toEqual([VOICE_KEYBOARD, english]);
    expect(upgraded.knownKeyboardIds).toEqual(catalogKeyboardIds());
    expect(reconcileKeyboardsWithCatalog(upgraded)).toBe(upgraded);
  });

  it('显式移除过的 id 不追加，但仍记入已知', () => {
    const english = KEYBOARD_CATALOG[0].entry.id;
    const upgraded = reconcileKeyboardsWithCatalog({
      ...defaultDeviceState(),
      knownKeyboardIds: [],
      keyboardsOptedOut: [english],
    });

    expect(upgraded.keyboards.map((item) => item.id)).not.toContain(english);
    expect(upgraded.knownKeyboardIds).toContain(english);
  });

  it('列表为空只可能是从未初始化：先给两个语音面', () => {
    const reconciled = reconcileKeyboardsWithCatalog({ ...defaultDeviceState(), keyboards: [] });

    expect(reconciled.keyboards.slice(0, 2)).toEqual([VOICE_KEYBOARD]);
  });
});

describe('历史日志走契约（files 历史行：移动端两份日志 = mergeHistoryLogs([app, keyboard])）', () => {
  const now = Date.parse('2026-08-23T00:00:00.000Z');

  it('按 id 去重，墓碑压过同 id 的任何行，按 createdAt 降序；墓碑形状只有 id 与 deletedAt', () => {
    const tombstone = makeHistoryTombstone('kb-1', '2026-08-21T00:00:00.000Z');

    expect(tombstone).toEqual({ id: 'kb-1', deletedAt: '2026-08-21T00:00:00.000Z' });
    const merged = mergeHistoryLogs(
      [
        lines(entry('app-1', '2026-08-20T00:00:00.000Z'), tombstone),
        lines(entry('kb-1', '2026-08-19T00:00:00.000Z'), entry('kb-2', '2026-08-22T00:00:00.000Z')),
      ],
      'forever',
      now,
    );

    expect(merged.map((item) => item.id)).toEqual(['kb-2', 'app-1']);
  });

  it('半截尾行单独跳过；保留期过滤；保留期 none 即关闭历史', () => {
    const app = `${lines(entry('old', '2026-08-01T00:00:00.000Z'), entry('new', '2026-08-22T12:00:00.000Z'))}{"id":"half","status":"inser`;

    expect(mergeHistoryLogs([app, null], '7d', now).map((item) => item.id)).toEqual(['new']);
    expect(mergeHistoryLogs([app, null], 'none', now)).toEqual([]);
  });

  it('压缩只丢过期行与被本日志墓碑压住的行；坏行与墓碑原样写回；无变化不重写；保留期 none 给空串', () => {
    const text = `${lines(entry('old', '2026-08-01T00:00:00.000Z'), makeHistoryTombstone('gone', '2026-08-02T00:00:00.000Z'), entry('new', '2026-08-22T00:00:00.000Z'))}{"half\n`;
    const compacted = compactHistoryLog(text, '7d', now);

    expect(compacted.changed).toBe(true);
    expect(
      parseHistoryLog(compacted.text).map((line) =>
        line.kind === 'entry'
          ? line.entry.id
          : line.kind === 'tombstone'
            ? `tomb:${line.tombstone.id}`
            : 'unreadable',
      ),
    ).toEqual(['tomb:gone', 'new', 'unreadable']);
    expect(compactHistoryLog(compacted.text, '7d', now).changed).toBe(false);
    expect(compactHistoryLog(text, 'none', now)).toEqual({ changed: true, text: '' });
    expect(compactHistoryLog(null, 'none', now).changed).toBe(false);
  });
});
