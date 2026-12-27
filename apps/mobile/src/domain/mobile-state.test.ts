import {
  DEFAULT_MY_PREFERENCES,
  DICTIONARY_CAPACITY,
  DICTIONARY_ENTRY_SCHEMA,
  DICTIONARY_INJECTION_LIMIT,
  liveDictionaryEntries,
  selectVocabularyInjection,
} from '@pressay/contracts';
import { type AccountFile } from '@pressay/local-storage';
import { describe, expect, it } from 'vitest';

import { KEYBOARD_CATALOG, VOICE_KEYBOARD } from './keyboard-catalog';
import {
  DEFAULT_MOBILE_STATE,
  hasTypingKeyboard,
  makeHistoryEntry,
  mobileStateReducer,
  selectDisplayLocale,
  selectPreferences,
  selectStoredRetention,
  type HistoryEntry,
  type KeyboardEntry,
  type MobileState,
} from './mobile-state';

/** Contract item has no default value: Local line is identical to wire, fields are required. */
function dictionaryRow(overrides: {
  id: string;
  word: string;
  source: 'manual' | 'import';
  createdAt: string;
}) {
  return DICTIONARY_ENTRY_SCHEMA.parse({
    ...overrides,
    modifiedAt: overrides.createdAt,
    heardAs: [],
    frequencyUsed: 0,
    lastUsedAt: null,
    pinned: false,
    deletedAt: null,
    revision: null,
  });
}

function history(id: string, createdAt: string): HistoryEntry {
  return {
    id,
    status: 'inserted',
    text: id,
    appName: null,
    detectedLanguage: null,
    durationMs: 1,
    wordCount: 1,
    createdAt,
  };
}

function signInAction(userId: string) {
  return {
    type: 'signed-in' as const,
    session: { accessToken: 'a'.repeat(43), expiresAt: '2026-08-30T00:00:00.000Z' },
    user: { id: userId, email: `${userId}@example.com`, createdAt: '2026-07-20T00:00:00.000Z' },
  };
}

function accountFor(
  userId: string,
  preferences: Partial<AccountFile['preferences']> = {},
): AccountFile {
  return {
    user: { id: userId, email: `${userId}@example.com`, createdAt: '2026-07-20T00:00:00.000Z' },
    preferences: { ...DEFAULT_MY_PREFERENCES, ...preferences },
  };
}

describe('mobile state（三级所有权在内存里的投影）', () => {
  it('登录只写会话与 userId 进 auth；建档只带身份不占位偏好，等 GET /v1/me 回执', () => {
    const next = mobileStateReducer(DEFAULT_MOBILE_STATE, signInAction('user-1'));

    expect(next.auth).toEqual({
      session: { accessToken: 'a'.repeat(43), expiresAt: '2026-08-30T00:00:00.000Z' },
      userId: 'user-1',
    });
    expect(next.ownerId).toBe('user-1');
    expect(next.account?.user.email).toBe('user-1@example.com');
    // Login registration only requires identity information: `preferences` is missing, indicating that there is no server response yet. The default value is displayed.
    expect(next.account?.preferences).toBeUndefined();
    expect(next.preferencesKnown).toBe(false);
    expect(selectPreferences(next)).toEqual(DEFAULT_MY_PREFERENCES);
  });

  it('会话失效与登出都只解绑：设备偏好保留，账户级投影清空、文件留在磁盘', () => {
    const signedIn = mobileStateReducer(
      {
        ...DEFAULT_MOBILE_STATE,
        device: { ...DEFAULT_MOBILE_STATE.device, keyboardHaptics: false, onboardingStep: 10 },
      },
      signInAction('user-1'),
    );
    const withData = mobileStateReducer(
      mobileStateReducer(signedIn, { type: 'dictionary-save', word: 'Pressay' }),
      { type: 'history-add', entry: history('kept', '2026-07-30T00:00:00.000Z') },
    );
    for (const action of [{ type: 'session-expired' } as const, { type: 'signed-out' } as const]) {
      const next = mobileStateReducer(withData, action);
      expect(next.auth).toBeNull();
      expect(next.ownerId).toBeNull();
      expect(next.account).toBeNull();
      expect(next.device.onboardingStep).toBe(10);
      expect(next.device.keyboardHaptics).toBe(false);
      expect(next.device.keyboards).toEqual(withData.device.keyboards);
      expect(next.history).toEqual([]);
      expect(next.dictionary).toEqual([]);
    }
  });

  it('同一账户重登保留投影（不会用空词典覆盖磁盘），不同账户登录时清空等待重新装载', () => {
    const owned = mobileStateReducer(
      {
        ...mobileStateReducer(DEFAULT_MOBILE_STATE, signInAction('user-1')),
        history: [history('private', '2026-07-30T00:00:00.000Z')],
        dictionary: [
          dictionaryRow({
            id: 'w1',
            word: 'DeepFlywheel',
            source: 'manual',
            createdAt: '2026-07-25T00:00:00.000Z',
          }),
        ],
        dictionaryRevision: 9,
      },
      signInAction('user-1'),
    );

    expect(owned.history).toHaveLength(1);
    expect(owned.dictionary).toHaveLength(1);
    expect(owned.dictionaryRevision).toBe(9);

    const switched = mobileStateReducer(owned, signInAction('user-2'));

    expect(switched.ownerId).toBe('user-2');
    expect(switched.account?.user.id).toBe('user-2');
    expect(switched.history).toHaveLength(0);
    expect(switched.dictionary).toHaveLength(0);
    expect(switched.dictionaryRevision).toBe(0);
  });

  it('owner 变化即丢弃：带旧 owner 的装载、回执与合并结果一律不进状态', () => {
    const userTwo = mobileStateReducer(
      mobileStateReducer(DEFAULT_MOBILE_STATE, signInAction('user-1')),
      signInAction('user-2'),
    );
    const staleLoad = mobileStateReducer(userTwo, {
      type: 'account-loaded',
      ownerId: 'user-1',
      account: accountFor('user-1', { historyRetention: '7d' }),
      history: [history('theirs', '2026-07-30T00:00:00.000Z')],
      dictionary: {
        revision: 3,
        entries: [
          dictionaryRow({
            id: 'w1',
            word: 'Old',
            source: 'manual',
            createdAt: '2026-07-25T00:00:00.000Z',
          }),
        ],
      },
    });

    expect(staleLoad).toBe(userTwo);
    expect(
      mobileStateReducer(userTwo, {
        type: 'account-received',
        ownerId: 'user-1',
        account: accountFor('user-1'),
      }),
    ).toBe(userTwo);
    expect(
      mobileStateReducer(userTwo, {
        type: 'preferences-patch',
        ownerId: 'user-1',
        patch: { locale: 'zh-TW' },
      }),
    ).toBe(userTwo);
    expect(
      mobileStateReducer(userTwo, {
        type: 'preferences-received',
        ownerId: 'user-1',
        preferences: DEFAULT_MY_PREFERENCES,
      }),
    ).toBe(userTwo);
    expect(
      mobileStateReducer(userTwo, {
        type: 'dictionary-merged',
        ownerId: 'user-1',
        file: { revision: 1, entries: [] },
      }),
    ).toBe(userTwo);
    expect(
      mobileStateReducer(userTwo, { type: 'history-replace', ownerId: 'user-1', history: [] }),
    ).toBe(userTwo);

    const loaded = mobileStateReducer(userTwo, {
      type: 'account-loaded',
      ownerId: 'user-2',
      account: accountFor('user-2', { historyRetention: '7d' }),
      history: [history('mine', '2026-07-30T00:00:00.000Z')],
      dictionary: { revision: 0, entries: [] },
    });

    expect(loaded.history.map((item) => item.id)).toEqual(['mine']);
    expect(selectPreferences(loaded).historyRetention).toBe('7d');
  });

  it('压缩历史只认真拿到的保留期：占位默认值、缺失与损坏一律是 null', () => {
    // Log in to set your default preferences for the contract (`30d`). Once set, the preferences will be applied before the receipt arrives.
    // Deleting old records of users who selected "permanent" status—therefore, the retention period during the placeholder period is "unknown".
    const signedIn = mobileStateReducer(DEFAULT_MOBILE_STATE, signInAction('user-1'));

    expect(selectPreferences(signedIn).historyRetention).toBe(
      DEFAULT_MY_PREFERENCES.historyRetention,
    );
    expect(selectStoredRetention(signedIn)).toBeNull();

    // account.json is missing or damaged: `account` is null. The identity is inherited from the login response, and preferences are still not counted.
    const corrupt = mobileStateReducer(signedIn, {
      type: 'account-loaded',
      ownerId: 'user-1',
      account: null,
      history: [],
      dictionary: { revision: 0, entries: [] },
    });

    expect(selectStoredRetention(corrupt)).toBeNull();

    // account.json exists but `preferences` is missing (log-in profile only contains identity): It is also "not readable".
    const identityOnly = mobileStateReducer(signedIn, {
      type: 'account-loaded',
      ownerId: 'user-1',
      account: {
        user: { id: 'user-1', email: 'user-1@example.com', createdAt: '2026-07-20T00:00:00.000Z' },
      },
      history: [],
      dictionary: { revision: 0, entries: [] },
    });

    expect(identityOnly.preferencesKnown).toBe(false);
    expect(selectStoredRetention(identityOnly)).toBeNull();
    expect(selectPreferences(identityOnly)).toEqual(DEFAULT_MY_PREFERENCES);

    // Readed, or the server has received a receipt: This is the retention period for this account.
    const loaded = mobileStateReducer(corrupt, {
      type: 'account-loaded',
      ownerId: 'user-1',
      account: accountFor('user-1', { historyRetention: 'forever' }),
      history: [],
      dictionary: { revision: 0, entries: [] },
    });

    expect(selectStoredRetention(loaded)).toBe('forever');
    const received = mobileStateReducer(corrupt, {
      type: 'account-received',
      ownerId: 'user-1',
      account: accountFor('user-1', { historyRetention: 'forever' }),
    });

    expect(selectStoredRetention(received)).toBe('forever');

    // Switch account to "unknown": Whether the previous account has read it does not mean this account has read it.
    expect(selectStoredRetention(mobileStateReducer(loaded, signInAction('user-2')))).toBeNull();
    // Log out to clear the projection, and also clear this criterion.
    expect(selectStoredRetention(mobileStateReducer(loaded, { type: 'signed-out' }))).toBeNull();
  });

  it('磁盘上没有账户缓存时保留登录身份；回执到达整份替换', () => {
    const signedIn = mobileStateReducer(DEFAULT_MOBILE_STATE, signInAction('user-1'));
    const loaded = mobileStateReducer(signedIn, {
      type: 'account-loaded',
      ownerId: 'user-1',
      account: null,
      history: [],
      dictionary: { revision: 0, entries: [] },
    });

    expect(loaded.account?.user.id).toBe('user-1');
    const received = mobileStateReducer(loaded, {
      type: 'account-received',
      ownerId: 'user-1',
      account: accountFor('user-1', { locale: 'zh-TW', onboardingCompleted: true }),
    });

    expect(selectPreferences(received).onboardingCompleted).toBe(true);
    expect(selectPreferences(received).locale).toBe('zh-TW');
  });

  it('键盘学词日志每行只合并一次：消费记录随装载读入、随合并更新，改词形后重读不复活旧词', () => {
    const signedIn = mobileStateReducer(DEFAULT_MOBILE_STATE, signInAction('user-1'));
    const log = JSON.stringify({
      op: 'learn',
      id: 'k-1',
      word: 'Pressey',
      heardAs: 'Pressy',
      createdAt: '2026-09-04T08:00:00.000Z',
    });
    const loaded = mobileStateReducer(signedIn, {
      type: 'account-loaded',
      ownerId: 'user-1',
      account: null,
      history: [],
      dictionary: { revision: 0, entries: [], keyboardLogConsumed: ['k-0'] },
    });

    expect(loaded.dictionaryLogConsumed).toEqual(['k-0']);
    const applied = mobileStateReducer(loaded, {
      type: 'dictionary-apply-log',
      ownerId: 'user-1',
      log,
    });

    expect(applied.dictionary.map((entry) => entry.word)).toEqual(['Pressey']);
    expect(applied.dictionaryLogConsumed).toEqual(['k-1']);
    const id = applied.dictionary[0]!.id;
    const renamed = mobileStateReducer(applied, { type: 'dictionary-save', id, word: 'Pressay' });
    const replayed = mobileStateReducer(renamed, {
      type: 'dictionary-apply-log',
      ownerId: 'user-1',
      log,
    });

    expect(replayed).toBe(renamed);
  });

  it('偏好本地补丁立即生效，回执覆盖整份', () => {
    const signedIn = mobileStateReducer(DEFAULT_MOBILE_STATE, signInAction('user-1'));
    const patched = mobileStateReducer(signedIn, {
      type: 'preferences-patch',
      ownerId: 'user-1',
      patch: { spokenLanguages: ['ja'], historyRetention: 'none' },
    });

    expect(selectPreferences(patched).spokenLanguages).toEqual(['ja']);
    expect(selectPreferences(patched).historyRetention).toBe('none');
    const received = mobileStateReducer(patched, {
      type: 'preferences-received',
      ownerId: 'user-1',
      preferences: { ...DEFAULT_MY_PREFERENCES, spokenLanguages: ['ja', 'en'] },
    });

    expect(selectPreferences(received).spokenLanguages).toEqual(['ja', 'en']);
    expect(selectPreferences(received).historyRetention).toBe(
      DEFAULT_MY_PREFERENCES.historyRetention,
    );
  });

  it('桌面最近翻译选择随账户回执跨端保存，不改变常用语言顺序', () => {
    const signedIn = mobileStateReducer(DEFAULT_MOBILE_STATE, signInAction('user-1'));
    const preferences = {
      ...DEFAULT_MY_PREFERENCES,
      translationLanguages: ['en-US', 'ja'],
      lastTranslationLanguage: 'ja',
    };
    const received = mobileStateReducer(signedIn, {
      type: 'preferences-received',
      ownerId: 'user-1',
      preferences,
    });

    expect(selectPreferences(received)).toMatchObject({
      translationLanguages: ['en-US', 'ja'],
      lastTranslationLanguage: 'ja',
    });
    const switched = mobileStateReducer(received, signInAction('user-2'));

    expect(selectPreferences(switched).lastTranslationLanguage).toBeNull();
  });

  it('界面语言：本机覆盖 > 账户显式语言 > 系统；切换界面语言不动口述语言', () => {
    const signedIn = mobileStateReducer(DEFAULT_MOBILE_STATE, signInAction('user-1'));
    const fromAccount = mobileStateReducer(signedIn, {
      type: 'account-received',
      ownerId: 'user-1',
      account: accountFor('user-1', { locale: 'zh-TW', spokenLanguages: ['en'] }),
    });

    expect(selectDisplayLocale(fromAccount)).toBe('zh-TW');
    const overridden = mobileStateReducer(fromAccount, {
      type: 'set-locale-override',
      locale: 'en-US',
    });

    expect(selectDisplayLocale(overridden)).toBe('en-US');
    expect(overridden.device.localeOverride).toBe('en-US');
    expect(selectPreferences(overridden).spokenLanguages).toEqual(['en']);
    const following = mobileStateReducer(overridden, { type: 'set-locale-override', locale: null });

    expect(following.device.localeOverride).toBeNull();
    expect(selectDisplayLocale(following)).toBe('zh-TW');
  });

  it('同一 runId 只追加一次：重复的 history-add 不进投影', () => {
    const once = mobileStateReducer(DEFAULT_MOBILE_STATE, {
      type: 'history-add',
      entry: history('run-1', '2026-08-01T00:00:00.000Z'),
    });
    const twice = mobileStateReducer(once, {
      type: 'history-add',
      entry: history('run-1', '2026-08-02T00:00:00.000Z'),
    });

    expect(twice).toBe(once);
    expect(twice.history).toHaveLength(1);
  });

  it('一条记录就是一个字符串：历史行只有交付文本与非正文元数据', () => {
    const entry = makeHistoryEntry({
      runId: 'run-1',
      text: '最终交付的文字',
      mode: 'dictation',
      durationMs: 1234.6,
      detectedLanguage: 'zh-CN',
      wordCount: 7,
    });

    expect(entry).toEqual({
      id: 'run-1',
      status: 'inserted',
      text: '最终交付的文字',
      // New Record Writing Mode: No mode is provided for old records, and the interface does not guess categories.
      mode: 'dictation',
      appName: null,
      detectedLanguage: 'zh-CN',
      durationMs: 1235,
      wordCount: 7,
      createdAt: entry.createdAt,
    });
    for (const gone of [
      'transcript',
      'refinedText',
      'raw',
      'live',
      'rewrites',
      'command',
      'inserted',
    ]) {
      expect(entry).not.toHaveProperty(gone);
    }
  });

  it('词典忽略大小写重复项', () => {
    const once = mobileStateReducer(DEFAULT_MOBILE_STATE, {
      type: 'dictionary-save',
      word: 'Pressay',
    });
    const twice = mobileStateReducer(once, { type: 'dictionary-save', word: 'pressay' });

    expect(twice.dictionary).toHaveLength(1);
  });

  it('全角写法也算重复——判重口径必须与桌面同一个归一化', () => {
    const once = mobileStateReducer(DEFAULT_MOBILE_STATE, {
      type: 'dictionary-save',
      word: 'Pressay',
    });
    const twice = mobileStateReducer(once, { type: 'dictionary-save', word: 'Ｐｒｅｓｓａｙ' });

    expect(liveDictionaryEntries(twice.dictionary)).toHaveLength(1);
  });

  it('删除是软删除：界面看不见，同一个词再加一次则复活', () => {
    const added = mobileStateReducer(DEFAULT_MOBILE_STATE, {
      type: 'dictionary-save',
      word: '飞轮',
    });
    const removed = mobileStateReducer(added, {
      type: 'dictionary-delete',
      id: added.dictionary[0]?.id ?? '',
    });

    expect(liveDictionaryEntries(removed.dictionary)).toHaveLength(0);
    expect(removed.dictionary).toHaveLength(1);

    const revived = mobileStateReducer(removed, { type: 'dictionary-save', word: '飞轮' });

    expect(liveDictionaryEntries(revived.dictionary)).toHaveLength(1);
  });

  it('容量裁剪不淘汰手动条目——直接 slice 会把用户亲手加的词丢掉', () => {
    const rows = Array.from({ length: DICTIONARY_CAPACITY }, (_, index) =>
      dictionaryRow({
        id: `auto-${String(index)}`,
        word: `占位${String(index).padStart(4, '0')}`,
        source: 'import',
        createdAt: '2025-01-01T00:00:00.000Z',
      }),
    );
    const next = mobileStateReducer(
      { ...DEFAULT_MOBILE_STATE, dictionary: rows },
      { type: 'dictionary-save', word: '手动词' },
    );
    const live = liveDictionaryEntries(next.dictionary);

    expect(live).toHaveLength(DICTIONARY_CAPACITY);
    expect(live.some((entry) => entry.word === '手动词')).toBe(true);
  });

  it('注入取词受上限约束——不截断会让请求撞上契约上限，整次口述直接失败', () => {
    const rows = Array.from({ length: DICTIONARY_INJECTION_LIMIT + 20 }, (_, index) =>
      dictionaryRow({
        id: `w-${String(index)}`,
        word: `词条${String(index).padStart(4, '0')}`,
        source: 'manual',
        createdAt: '2026-08-01T00:00:00.000Z',
      }),
    );

    expect(selectVocabularyInjection(rows)).toHaveLength(DICTIONARY_INJECTION_LIMIT);
  });

  it('改词形与桌面同规矩：清空误听形、转手动、拒绝重名', () => {
    // These three features were previously only available on the desktop. Having a set of configurations on each end will not cause errors, but it will only result in different representations of the same dictionary.
    // Over-clearing can be particularly fatal: paired instructions will refer to the pronunciation of the old form to write the new word.
    const seeded = mobileStateReducer(DEFAULT_MOBILE_STATE, {
      type: 'dictionary-save',
      word: '瑞赛',
    });
    const withHeardAs = {
      ...seeded,
      dictionary: seeded.dictionary.map((entry) => ({ ...entry, heardAs: ['瑞塞'] })),
    };
    const renamed = mobileStateReducer(withHeardAs, {
      type: 'dictionary-save',
      id: withHeardAs.dictionary[0]?.id ?? '',
      word: '普瑞赛',
    });

    expect(renamed.dictionary[0]?.word).toBe('普瑞赛');
    expect(renamed.dictionary[0]?.heardAs).toEqual([]);
    expect(renamed.dictionary[0]?.source).toBe('manual');

    const other = mobileStateReducer(renamed, { type: 'dictionary-save', word: '飞轮' });
    const clash = mobileStateReducer(other, {
      type: 'dictionary-save',
      id: other.dictionary.find((entry) => entry.word === '飞轮')?.id ?? '',
      word: '普瑞赛',
    });

    expect(clash.dictionary.map((entry) => entry.word).sort()).toEqual(['普瑞赛', '飞轮']);
  });

  it('形态红线对手动来源同样有效，超长不静默截断', () => {
    const rejected = mobileStateReducer(DEFAULT_MOBILE_STATE, {
      type: 'dictionary-save',
      word: 'x'.repeat(120),
    });

    expect(rejected.dictionary).toHaveLength(0);
    expect(
      mobileStateReducer(DEFAULT_MOBILE_STATE, { type: 'dictionary-save', word: '的' }).dictionary,
    ).toHaveLength(0);
  });

  it('交付出口回写使用次数，排序才有燃料', () => {
    const signedIn = mobileStateReducer(DEFAULT_MOBILE_STATE, signInAction('owner-a'));
    const added = mobileStateReducer(signedIn, { type: 'dictionary-save', word: 'DeepFlywheel' });
    const used = mobileStateReducer(added, {
      type: 'dictionary-note-usage',
      ownerId: 'owner-a',
      text: 'DeepFlywheel ships DeepFlywheel.',
    });

    expect(used.dictionary[0]?.frequencyUsed).toBe(2);
    expect(used.dictionary[0]?.lastUsedAt).not.toBeNull();
  });

  it('使用统计回写带错 owner 即整体拒绝：迟到的 run 终态不得喂当前账户的词典', () => {
    const signedIn = mobileStateReducer(DEFAULT_MOBILE_STATE, signInAction('owner-b'));
    const added = mobileStateReducer(signedIn, { type: 'dictionary-save', word: 'DeepFlywheel' });
    const stale = mobileStateReducer(added, {
      type: 'dictionary-note-usage',
      ownerId: 'owner-a',
      text: 'DeepFlywheel',
    });

    expect(stale).toBe(added);

    const signedOut = mobileStateReducer(added, { type: 'signed-out' });

    expect(
      mobileStateReducer(signedOut, {
        type: 'dictionary-note-usage',
        ownerId: 'owner-b',
        text: 'DeepFlywheel',
      }),
    ).toBe(signedOut);
  });
});

describe('键盘列表', () => {
  const english = KEYBOARD_CATALOG[0].entry;
  const pinyin = KEYBOARD_CATALOG[1].entry;

  function withKeyboards(entries: KeyboardEntry[]): MobileState {
    return {
      ...DEFAULT_MOBILE_STATE,
      device: { ...DEFAULT_MOBILE_STATE.device, keyboards: entries },
    };
  }

  it('全新安装只启用唯一语音面', () => {
    expect(DEFAULT_MOBILE_STATE.device.keyboards.map((item) => item.id)).toEqual(['voice']);
  });

  it('登录后补默认打字键盘：语音面仍排第一，重复触发不叠加；未登录不补', () => {
    const fresh = withKeyboards([VOICE_KEYBOARD]);

    expect(
      mobileStateReducer(fresh, { type: 'login-default-keyboards', systemLocale: 'zh-Hans-CN' }),
    ).toBe(fresh);
    const signedIn = mobileStateReducer(fresh, signInAction('user-1'));
    const seeded = mobileStateReducer(signedIn, {
      type: 'login-default-keyboards',
      systemLocale: 'zh-Hans-CN',
    });

    expect(seeded.device.keyboards.map((item) => item.id)).toEqual([
      'voice',
      english.id,
      pinyin.id,
    ]);
    expect(
      mobileStateReducer(seeded, { type: 'login-default-keyboards', systemLocale: 'zh-Hans-CN' }),
    ).toBe(seeded);
  });

  it('列表始终至少保留一项，删到最后一项时删除无效', () => {
    const single = withKeyboards([VOICE_KEYBOARD]);

    expect(mobileStateReducer(single, { type: 'keyboard-remove', id: 'voice' })).toBe(single);
  });

  it('移除写入 optedOut，重新添加即撤销', () => {
    const both = withKeyboards([VOICE_KEYBOARD, english]);
    const removed = mobileStateReducer(both, { type: 'keyboard-remove', id: english.id });

    expect(removed.device.keyboards.map((item) => item.id)).toEqual(['voice']);
    expect(removed.device.keyboardsOptedOut).toEqual([english.id]);

    const readded = mobileStateReducer(removed, { type: 'keyboard-add', entry: english });

    expect(readded.device.keyboards.map((item) => item.id)).toEqual(['voice', english.id]);
    expect(readded.device.keyboardsOptedOut).toEqual([]);
  });

  it('重复添加同一 id 无效', () => {
    const state = withKeyboards([VOICE_KEYBOARD, english]);

    expect(mobileStateReducer(state, { type: 'keyboard-add', entry: english })).toBe(state);
  });

  it('重排只接受同一集合；陈旧 ids 整体丢弃而不是产出残缺列表', () => {
    const state = withKeyboards([VOICE_KEYBOARD, english, pinyin]);
    const reordered = mobileStateReducer(state, {
      type: 'keyboard-reorder',
      ids: [english.id, 'voice', pinyin.id],
    });

    expect(reordered.device.keyboards.map((item) => item.id)).toEqual([
      english.id,
      'voice',
      pinyin.id,
    ]);

    // All three obsolete inputs: one less, one more, and an unknown ID must result in no operation.
    expect(
      mobileStateReducer(state, { type: 'keyboard-reorder', ids: [english.id, 'voice'] }),
    ).toBe(state);
    expect(
      mobileStateReducer(state, {
        type: 'keyboard-reorder',
        ids: [english.id, 'voice', pinyin.id, 'ime:ja-JP:kana'],
      }),
    ).toBe(state);
    expect(
      mobileStateReducer(state, {
        type: 'keyboard-reorder',
        ids: [english.id, 'voice', 'ime:ja-JP:kana'],
      }),
    ).toBe(state);
  });

  it('hasTypingKeyboard 只认 IME 型', () => {
    expect(hasTypingKeyboard(withKeyboards([VOICE_KEYBOARD]))).toBe(false);
    expect(hasTypingKeyboard(withKeyboards([VOICE_KEYBOARD, english]))).toBe(true);
  });
});

it('pins through the shared contract and soft-deletes a selection only for the originating account', () => {
  const dictionary = ['first', 'second', 'third'].map((id) =>
    dictionaryRow({ id, word: id, source: 'manual', createdAt: '2026-10-01T00:00:00Z' }),
  );
  const pinned = mobileStateReducer(
    { ...DEFAULT_MOBILE_STATE, ownerId: 'account', dictionary },
    { type: 'dictionary-pin', id: 'first', pinned: true },
  );
  expect(pinned.dictionary[0]).toMatchObject({ pinned: true, revision: null });
  const remove = {
    type: 'dictionary-delete-many' as const,
    ownerId: 'account',
    ids: ['first', 'second'],
  };
  expect(mobileStateReducer({ ...pinned, ownerId: 'other' }, remove).dictionary).toBe(
    pinned.dictionary,
  );
  const deleted = mobileStateReducer(pinned, remove).dictionary;
  expect(liveDictionaryEntries(deleted).map((entry) => entry.id)).toEqual(['third']);
  expect(deleted[0]?.deletedAt).toBeTruthy();
  expect(deleted[0]?.deletedAt).toBe(deleted[1]?.deletedAt);
});
