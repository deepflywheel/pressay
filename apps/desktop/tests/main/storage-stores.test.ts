import { onPlatform } from '../support/test-platform.js';
import { DatabaseSync } from 'node:sqlite';
import { publicKey, readContext } from '../support/context-keys.js';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { DEFAULT_MY_PREFERENCES } from '@pressay/contracts';
import { type HistoryEntry } from '@pressay/local-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Device preferences and rules for writing historical files.
 *
 * - `device.json`: Changes are written directly, 200 ms for merging; unknown fields are passed through without isolation, and isolation is only applied when the top-level type is incorrect.
 * - `history.jsonl`: Compression is performed only when a row is discarded; retention period: `none` to delete files.
 */
let userDataDir: string;
const profile = vi.hoisted(() => ({ kind: 'production' }));
vi.mock('@runtime-profile-definition', async (importOriginal) => {
  const original = await importOriginal<{ RUNTIME_PROFILE_DEFINITION: Record<string, unknown> }>();
  return {
    ...original,
    RUNTIME_PROFILE_DEFINITION: {
      ...original.RUNTIME_PROFILE_DEFINITION,
      get kind() {
        return profile.kind;
      },
    },
  };
});

vi.mock('electron', () => ({
  app: { getPath: (): string => userDataDir, getVersion: (): string => '0.0.0-test' },
}));

const { localData } = await import('../../src/main/storage/local-data.js');
const { deviceStore } = await import('../../src/main/storage/device-store.js');
const { historyStore } = await import('../../src/main/storage/history-store.js');
const { accountStore } = await import('../../src/main/account/account-store.js');

const OWNER = '3ae0a812-60a4-4af8-ab10-8183c352b1ed';

it('[pressay-rf-2026-10-23-6] 恢复全文原子替换残片，重载或录音过期后仍保留全文与原时间', () => {
  const recordingId = '016eb5de-2cd7-4808-9ab2-cb73380c0b18';
  const normalId = '539d3965-42c8-41eb-9e07-d2ba9fedbd6f';
  const partial = {
    ...entry('partial', 0),
    recordingId,
    status: 'closed' as const,
    asrComplete: false,
    text: '城中有',
  };
  writeFileSync(accountFile('history.jsonl'), 'damaged history line\n');
  historyStore.append(partial);
  historyStore.append({ ...entry('delivered', 0), recordingId: normalId, text: '正常终稿' });
  localData.unbind();
  localData.bind(OWNER);

  expect(historyStore.restoreRecording(recordingId, '完整的恢复文字')).toBe(true);
  expect(historyStore.restoreRecording(normalId, '不应覆盖')).toBe(false);
  localData.unbind();
  localData.bind(OWNER);
  // The entire text for file recognition is the ASR original text: Write back to history while generating a transcript; lines that were not recovered do not have this field added out of thin air.
  expect(historyStore.list().find((row) => row.id === partial.id)).toMatchObject({
    text: '完整的恢复文字',
    transcript: '完整的恢复文字',
    asrComplete: true,
    createdAt: partial.createdAt,
    status: 'closed',
  });
  expect(historyStore.list().find((row) => row.id === 'delivered')).not.toHaveProperty(
    'transcript',
  );
  expect(readFileSync(accountFile('history.jsonl'), 'utf8')).toContain('damaged history line');
  expect(historyStore.restoreRecording(recordingId, '不重复覆盖')).toBe(false);
  expect(historyStore.restoreRecording('deleted-recording', '不应复活')).toBe(false);
  historyStore.applyRetention('none');

  expect(historyStore.restoreRecording(recordingId, '不应保存')).toBe(false);
  expect(existsSync(accountFile('history.jsonl'))).toBe(false);
});

it('主动重试转录原位把正文换成新成稿、口述原文换成新识别结果：已完成的行也替换，身份、时间与出口状态不变；指令行与翻译行永不替换', () => {
  const recordingId = '016eb5de-2cd7-4808-9ab2-cb73380c0b18';
  const commandRecording = '539d3965-42c8-41eb-9e07-d2ba9fedbd6f';
  const done = {
    ...entry('done', 0),
    recordingId,
    mode: 'dictation' as const,
    text: '整理过的成稿。',
    transcript: '嗯原来的原话',
    wordCount: 7,
  };
  const closed = {
    ...entry('closed', 0),
    recordingId: '6a0e43a6-9f5e-4f5e-8f65-7b0c2a4f6f10',
    status: 'closed' as const,
    asrComplete: false,
    text: '残片',
  };
  const command = {
    ...entry('command', 0),
    recordingId: commandRecording,
    mode: 'command' as const,
    text: 'Model result.',
    command: { original: '原选区', instruction: '翻译成英文' },
  };
  const translationRecording = '0b8a6c2e-5d1f-4c0a-9e3b-7f2d1a4c6e90';
  const translation = {
    ...entry('translation', 0),
    recordingId: translationRecording,
    mode: 'dictation' as const,
    inputMode: 'translation' as const,
    text: 'See you tomorrow.',
    transcript: '明天见',
  };
  for (const row of [done, closed, command, translation]) historyStore.append(row);

  expect(historyStore.hasRecordingText(recordingId)).toBe(true);
  expect(historyStore.hasRecordingText('deleted-recording')).toBe(false);

  const refined = (text: string, transcript: string) => ({ text, transcript, wordCount: 42 });

  expect(historyStore.canRetranscribe(recordingId)).toBe(true);
  expect(historyStore.canRetranscribe(commandRecording)).toBe(false);
  expect(historyStore.canRetranscribe(translationRecording)).toBe(false);
  expect(historyStore.canRetranscribe('deleted-recording')).toBe(false);
  expect(historyStore.retranscribeRecording(recordingId, refined('   ', '原话'))).toBe(false);
  expect(
    historyStore.retranscribeRecording(
      recordingId,
      refined('重新整理出来的成稿。', '嗯重新识别出来的原话'),
    ),
  ).toBe(true);
  expect(
    historyStore.retranscribeRecording(
      closed.recordingId,
      refined('残片补全并整理了。', '残片补全了'),
    ),
  ).toBe(true);
  expect(
    historyStore.retranscribeRecording(commandRecording, refined('翻译成英文。', '翻译成英文')),
  ).toBe(false);
  expect(
    historyStore.retranscribeRecording(translationRecording, refined('明天见啊。', '明天见啊')),
  ).toBe(false);
  expect(
    historyStore.retranscribeRecording('deleted-recording', refined('不应复活', '不应复活')),
  ).toBe(false);
  localData.unbind();
  localData.bind(OWNER);
  const rows = new Map(historyStore.list().map((row) => [row.id, row]));

  expect(rows.size).toBe(4);
  expect(rows.get('translation')).toMatchObject({
    text: 'See you tomorrow.',
    transcript: '明天见',
    inputMode: 'translation',
  });
  expect(rows.get('done')).toMatchObject({
    text: '重新整理出来的成稿。',
    transcript: '嗯重新识别出来的原话',
    status: 'inserted',
    createdAt: done.createdAt,
    recordingId,
    // The number of characters comes from the metadata of the organized result and is not recalculated on this machine.
    wordCount: 42,
  });
  expect(rows.get('done')).not.toHaveProperty('asrComplete');
  expect(rows.get('closed')).toMatchObject({
    text: '残片补全并整理了。',
    transcript: '残片补全了',
    status: 'closed',
    asrComplete: true,
    createdAt: closed.createdAt,
  });
  expect(rows.get('command')).toMatchObject({ text: 'Model result.', command: command.command });
  expect(rows.get('command')).not.toHaveProperty('transcript');
  historyStore.applyRetention('none');

  expect(historyStore.canRetranscribe(recordingId)).toBe(false);
  expect(historyStore.retranscribeRecording(recordingId, refined('不应保存', '不应保存'))).toBe(
    false,
  );
});

it('重试成稿落成的历史行：身份与时间取录音自己的，同 id 不重复追加，保存期限为「从不」时不接受', () => {
  const recordingId = '016eb5de-2cd7-4808-9ab2-cb73380c0b18';
  const createdAt = new Date(Date.now() - 3_600_000).toISOString();
  const row = {
    id: recordingId,
    recordingId,
    status: 'closed' as const,
    asrComplete: true,
    text: '整理好的成稿。',
    transcript: '嗯识别原话',
    mode: 'dictation' as const,
    inputMode: 'dictation' as const,
    appName: null,
    detectedLanguage: 'zh',
    durationMs: 1_000,
    wordCount: 6,
    createdAt,
  };

  expect(historyStore.hasRecordingRow(recordingId)).toBe(false);
  expect(historyStore.acceptsNewRows()).toBe(true);
  expect(historyStore.append(row)).toBe(true);
  expect(historyStore.hasRecordingRow(recordingId)).toBe(true);
  expect(historyStore.canRetranscribe(recordingId)).toBe(true);
  expect(historyStore.append({ ...row, text: '不应重复追加' })).toBe(false);
  localData.unbind();
  localData.bind(OWNER);

  expect(historyStore.list()).toEqual([row]);
  // Retry with in-place replacement, no new lines added.
  expect(
    historyStore.retranscribeRecording(recordingId, {
      text: '第二次成稿。',
      transcript: '第二次原话',
      wordCount: 5,
    }),
  ).toBe(true);
  expect(historyStore.list()).toEqual([
    { ...row, text: '第二次成稿。', transcript: '第二次原话', wordCount: 5 },
  ]);
  historyStore.applyRetention('none');

  expect(historyStore.acceptsNewRows()).toBe(false);
  expect(historyStore.append({ ...row, id: 'another' })).toBe(false);
});

it('首次登录无公钥时仍保存正文，上下文明示为 JSON null', () => {
  localData.unbind();
  localData.bind(OWNER);
  historyStore.applyRetention('forever');

  expect(
    historyStore.append({ ...entry('missing-key', 0), context: { visibleText: '私密文字' } }),
  ).toBe(true);
  const raw = storedEntries();

  expect(raw).not.toContain('私密文字');
  expect(JSON.parse(raw)).toMatchObject({ id: 'missing-key', context: null });
});

it('口述上下文随行落盘；给渲染层的视图不含上下文，重试转录与就地改写都保留该行原有的上下文', () => {
  const recordingId = '7c1f3f0e-51f4-4f3b-9d0a-0d6c1c0a4b11';
  const context = {
    appId: 'com.notion.id',
    windowTitle: '周报',
    input: { before: '上周', after: '下周' },
    visibleText: '星澜项目',
  };
  localData.unbind();
  localData.bind(OWNER);
  historyStore.applyRetention('forever');
  accountStore.applyMe(
    { id: OWNER, email: 'local@example.test', createdAt: new Date().toISOString() },
    accountStore.preferences(),
    publicKey,
  );
  const row = {
    ...entry('with-context', 0),
    recordingId,
    status: 'failed' as const,
    mode: 'dictation' as const,
    text: '明天开会。',
    transcript: '嗯明天开会',
    context,
  };

  expect(historyStore.append(row)).toBe(true);
  expect(historyStore.append(entry('plain', 1))).toBe(true);
  expect(storedEntries()).not.toContain('星澜项目');

  localData.unbind();
  localData.bind(OWNER);
  historyStore.applyRetention('forever');

  expect(
    readContext(historyStore.list().find((item) => item.id === 'with-context')!.context),
  ).toEqual(context);
  expect(historyStore.list().find((item) => item.id === 'plain')).not.toHaveProperty('context');
  // Rendering layer does not require context: This field is not present in the view, and the main process can still retrieve it on its own.
  const view = historyStore.listForRenderer();
  for (const item of view) {
    expect(item).not.toHaveProperty('context');
    expect(item).not.toHaveProperty('transcript');
  }

  expect(JSON.stringify(view)).not.toContain('星澜项目');
  expect(view.find((item) => item.id === 'with-context')).toMatchObject({
    text: '明天开会。',
    status: 'failed',
  });

  // Retry transcription in-place, replace text with original, do not re-read screen: context remains as spoken at that moment; failed → copied, not lost.
  expect(
    historyStore.retranscribeRecording(recordingId, {
      text: '明天上午开会。',
      transcript: '嗯明天上午开会',
      wordCount: 6,
    }),
  ).toBe(true);
  expect(historyStore.markCopied('with-context')).toBe(true);
  localData.unbind();
  localData.bind(OWNER);
  historyStore.applyRetention('forever');

  expect(historyStore.list().find((item) => item.id === 'with-context')).toMatchObject({
    text: '明天上午开会。',
    transcript: '嗯明天上午开会',
    status: 'copied',
    context: expect.objectContaining({ _encrypted: true }),
  });
});

it('口述原文随行落盘，旧行照常读取、合并与压缩；给渲染层的视图不含原文', () => {
  // Lines written in older versions are not included in the transcript; invalid values are treated as missing, and entire lines are not discarded (constitutional provision for "history preservation across versions").
  const legacy = { ...entry('legacy', 2) };
  const damaged = { ...entry('damaged-transcript', 1), transcript: 42 };
  mkdirSync(path.dirname(accountFile('history.jsonl')), { recursive: true });
  writeFileSync(
    accountFile('history.jsonl'),
    `${JSON.stringify(legacy)}\n${JSON.stringify(damaged)}\n`,
  );
  localData.unbind();
  localData.bind(OWNER);
  historyStore.applyRetention('forever');

  expect(
    historyStore.append({
      ...entry('with-transcript', 0),
      text: '明天开会。',
      transcript: '嗯明天开会',
    }),
  ).toBe(true);
  expect(storedEntries()).toContain('"transcript":"嗯明天开会"');

  localData.unbind();
  localData.bind(OWNER);
  historyStore.applyRetention('forever');

  expect(historyStore.list().map((row) => [row.id, row.transcript])).toEqual([
    ['with-transcript', '嗯明天开会'],
    ['damaged-transcript', undefined],
    ['legacy', undefined],
  ]);
  // Render layer does not require the original text: This field is not present in the view, other fields remain unchanged.
  const view = historyStore.listForRenderer();

  expect(view.map((row) => row.id)).toEqual(['with-transcript', 'damaged-transcript', 'legacy']);
  for (const row of view) expect(row).not.toHaveProperty('transcript');

  expect(view[0]).toMatchObject({ text: '明天开会。', status: 'inserted' });
  expect(historyStore.list()[0]!.transcript).toBe('嗯明天开会');

  // Both in-place rewriting (failed → copied, deleting other lines) and compression with retention period do not cause any lines to be lost, nor do they remove any original text.
  historyStore.remove('damaged-transcript');
  historyStore.applyRetention('30d');
  localData.unbind();
  localData.bind(OWNER);
  historyStore.applyRetention('30d');

  expect(historyStore.list().map((row) => [row.id, row.transcript])).toEqual([
    ['with-transcript', '嗯明天开会'],
    ['legacy', undefined],
  ]);
  historyStore.applyRetention('1d');

  expect(historyStore.list().map((row) => row.id)).toEqual(['with-transcript']);
  expect(storedEntries()).not.toContain('legacy');
});

function storedEntries(): string {
  const db = new DatabaseSync(accountFile('account.sqlite'), { readOnly: true });
  try {
    return db
      .prepare('SELECT entry FROM history_entries')
      .all()
      .map((row) => String(row.entry))
      .join('\n');
  } finally {
    db.close();
  }
}

function deviceFile(): string {
  return path.join(userDataDir, 'device.json');
}

function accountFile(name: string): string {
  return path.join(userDataDir, 'accounts', OWNER, name);
}

function entry(id: string, ageDays: number): HistoryEntry {
  return {
    id,
    status: 'inserted',
    text: id,
    appName: null,
    detectedLanguage: null,
    durationMs: 1_000,
    wordCount: 1,
    createdAt: new Date(Date.now() - ageDays * 24 * 3600 * 1_000).toISOString(),
  };
}

beforeEach(() => {
  profile.kind = 'production';
  userDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-storage-'));
  localData.unbind();
  localData.bind(OWNER);
  mkdirSync(path.dirname(accountFile('x')), { recursive: true });
});

afterEach(() => {
  vi.useRealTimers();
  localData.unbind();
  rmSync(userDataDir, { recursive: true, force: true });
});

describe('device.json', () => {
  it('旧设备数字进度与版本一起迁移落盘，未知字段和旧更新已读记录保留', () => {
    writeFileSync(
      deviceFile(),
      JSON.stringify({ onboardingStep: 13, lastSeenProductUpdate: '1.2', futureField: 'keep' }),
    );

    expect(deviceStore.get()).toMatchObject({
      onboardingStep: 18,
      onboardingFlowVersion: 5,
      lastSeenProductUpdate: '1.2',
      futureField: 'keep',
    });
    deviceStore.flush();

    expect(JSON.parse(readFileSync(deviceFile(), 'utf8'))).toMatchObject({
      onboardingStep: 18,
      onboardingFlowVersion: 5,
      futureField: 'keep',
    });
  });

  it('已有账号的引导进度跨版本保留归属和步骤，不把旧键位确认回退到口述介绍', () => {
    writeFileSync(
      deviceFile(),
      JSON.stringify({
        onboardingStep: 4,
        onboardingFlowVersion: 4,
        onboardingOwnerId: 'owner',
      }),
    );
    const expected = { onboardingStep: 5, onboardingFlowVersion: 5, onboardingOwnerId: 'owner' };
    expect(deviceStore.get()).toMatchObject(expected);
    deviceStore.flush();
    expect(JSON.parse(readFileSync(deviceFile(), 'utf8'))).toMatchObject(expected);
  });

  it('变更即生效，200 ms 内的多次变更合并为一次写', () => {
    vi.useFakeTimers();
    // The userData for each test case is a new directory; the store is a module-level singleton, which first replaces the cache from the previous directory.
    deviceStore.update({ interactionSounds: true });
    deviceStore.flush();
    const before = statSync(deviceFile()).mtimeMs;

    deviceStore.update({ interactionSounds: false });
    deviceStore.update({ launchAtLogin: false });
    deviceStore.update({ showInDock: false });

    expect(deviceStore.get()).toMatchObject({
      interactionSounds: false,
      launchAtLogin: false,
      showInDock: false,
    });
    expect(statSync(deviceFile()).mtimeMs).toBe(before);

    vi.advanceTimersByTime(200);
    const written = JSON.parse(readFileSync(deviceFile(), 'utf8')) as Record<string, unknown>;

    expect(written).toMatchObject({
      interactionSounds: false,
      launchAtLogin: false,
      showInDock: false,
    });
    expect(readdirSync(userDataDir).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  it('未知字段透传、字段错误各自回默认，文件不被隔离；重写时保留未知字段', () => {
    deviceStore.update({ interactionSounds: true });
    deviceStore.flush();
    writeFileSync(
      deviceFile(),
      JSON.stringify({ launchAtLogin: 'nope', futureField: 1, localeOverride: 'zh-TW' }),
    );
    // Switch to another Profile and then back, forcing the module-level store to reload from the original directory, simulating the next startup.
    const originalUserDataDir = userDataDir;
    const otherUserDataDir = mkdtempSync(path.join(tmpdir(), 'pressay-storage-reload-'));
    try {
      userDataDir = otherUserDataDir;

      expect(deviceStore.get().launchAtLogin).toBe(true);
    } finally {
      userDataDir = originalUserDataDir;
      rmSync(otherUserDataDir, { recursive: true, force: true });
    }

    const reloaded = deviceStore.get();

    expect(reloaded.launchAtLogin).toBe(true);
    expect(reloaded.localeOverride).toBe('zh-TW');
    deviceStore.update({ interactionSounds: false });
    deviceStore.flush();
    const rewritten = JSON.parse(readFileSync(deviceFile(), 'utf8')) as Record<string, unknown>;

    expect(rewritten.futureField).toBe(1);
    expect(rewritten.interactionSounds).toBe(false);
    expect(existsSync(deviceFile())).toBe(true);
    expect(readdirSync(userDataDir).some((name) => name.includes('.corrupt-'))).toBe(false);
  });
});

describe('account.json 建档', () => {
  // The id must pass the UUID verification of AUTH_USER_SCHEMA: the data will need to be read back from the disk during the next disk load after the creation.
  const USER = {
    id: '5e0c9c9a-1b7d-4f7e-8a3c-2d4b6f8a0c1e',
    email: 'storage@pressay.ai',
    createdAt: '2026-08-01T00:00:00.000Z',
  };

  it('登录建档只写身份不写偏好；preferences 缺失读者按 null 处理，展示退默认值', () => {
    accountStore.seedIdentity(USER);

    expect(JSON.parse(readFileSync(accountFile('account.json'), 'utf8'))).toEqual({
      user: USER,
      pendingPatch: {},
    });
    expect(accountStore.storedPreferences()).toBeNull();
    expect(accountStore.preferences()).toEqual(DEFAULT_MY_PREFERENCES);
    expect(accountStore.preferences().historyRetention).toBe('forever');
  });

  it('回执未到时的本地修改只进 pendingPatch，不把默认值拼成 preferences 写回', () => {
    accountStore.seedIdentity(USER);

    accountStore.applyLocalPatch({ historyRetention: '7d' });

    expect(JSON.parse(readFileSync(accountFile('account.json'), 'utf8'))).toEqual({
      user: USER,
      pendingPatch: { historyRetention: '7d' },
    });
    // Display immediately effective (default value with patches applied), but the storedPreferences() function still returns null.
    expect(accountStore.preferences().historyRetention).toBe('7d');
    expect(accountStore.storedPreferences()).toBeNull();
  });

  it('损坏的 account.json 被隔离、重新建档后偏好为 null，retention sweep 整轮不压缩', () => {
    vi.useFakeTimers();
    historyStore.applyRetention('forever');
    historyStore.append(entry('fresh', 1));
    historyStore.append(entry('old', 400));
    writeFileSync(accountFile('account.json'), '{"user": 42}');
    localData.unbind();
    localData.bind(OWNER);

    // Same as first login: load() returns null due to isolation, causing seedIdentity to use "no preferences setup".
    accountStore.seedIdentity(USER);

    expect(
      readdirSync(path.dirname(accountFile('x'))).some((name) =>
        name.startsWith('account.json.corrupt-'),
      ),
    ).toBe(true);
    expect(JSON.parse(readFileSync(accountFile('account.json'), 'utf8'))).toEqual({
      user: USER,
      pendingPatch: {},
    });
    expect(accountStore.storedPreferences()).toBeNull();

    // Unreadable retention period (null): The periodic cleanup processes have run through, and no lines have been compressed.
    historyStore.startRetentionSweep(
      () => accountStore.storedPreferences()?.historyRetention ?? null,
    );
    vi.advanceTimersByTime(10 * 60 * 1_000 * 10);
    const text = storedEntries();

    expect(text).toContain('"old"');
    expect(text).toContain('"fresh"');
    historyStore.stopRetentionSweep();
    historyStore.applyRetention('forever');
  });
});

describe('history.jsonl 压缩', () => {
  function version(): string | null {
    const file = accountFile('account.sqlite');
    if (!existsSync(file)) return null;
    const stat = statSync(file);
    return `${String(stat.ino)}:${String(stat.mtimeMs)}:${String(stat.size)}`;
  }

  it('没有过期行时不重写文件；有过期行才重写', () => {
    historyStore.append(entry('fresh', 1));
    historyStore.append(entry('old', 20));
    const before = version();

    historyStore.applyRetention('forever');

    expect(version()).toBe(before);
    // There is a deadline, but no row out-of-bounds, and rewriting is also not allowed.
    historyStore.applyRetention('30d');

    expect(version()).toBe(before);

    historyStore.applyRetention('7d');

    expect(version()).not.toBe(before);
    expect(historyStore.list().map((item) => item.id)).toEqual(['fresh']);
  });

  it('保留期 none 清除数据库中的历史行，且不再追加', () => {
    historyStore.append(entry('a', 1));
    historyStore.applyRetention('none');

    expect(existsSync(accountFile('history.jsonl'))).toBe(false);
    expect(historyStore.list()).toEqual([]);
    expect(historyStore.append(entry('b', 0))).toBe(false);
    historyStore.applyRetention('forever');
  });

  it('读不出来的行压缩时原样写回，删除只丢那一条', () => {
    writeFileSync(accountFile('history.jsonl'), JSON.stringify(entry('keep', 1)) + '\n');
    writeFileSync(accountFile('history.jsonl'), '{"half', { flag: 'a' });
    writeFileSync(accountFile('history.jsonl'), `\n${JSON.stringify(entry('old', 40))}\n`, {
      flag: 'a',
    });
    localData.unbind();
    localData.bind(OWNER);

    historyStore.applyRetention('30d');
    const text = storedEntries();

    expect(readFileSync(accountFile('history.jsonl'), 'utf8')).toContain('{"half');
    expect(text).toContain('"keep"');
    expect(text).not.toContain('"old"');

    historyStore.remove('keep');

    expect(readFileSync(accountFile('history.jsonl'), 'utf8')).toBe('{"half\n');
    historyStore.applyRetention('forever');
  });

  it('重新复制只把目标 failed 行就地改成 copied，并保留其它行与坏行', () => {
    writeFileSync(accountFile('history.jsonl'), '{"half\n');
    historyStore.append({ ...entry('failed', 1), status: 'failed', text: '待重新复制' });
    historyStore.append({ ...entry('inserted', 1), status: 'inserted' });
    localData.unbind();
    localData.bind(OWNER);

    expect(historyStore.markCopied('failed')).toBe(true);
    expect(historyStore.list().find((item) => item.id === 'failed')?.status).toBe('copied');
    expect(historyStore.list().find((item) => item.id === 'inserted')?.status).toBe('inserted');
    expect(readFileSync(accountFile('history.jsonl'), 'utf8')).toContain('{"half\n');
    expect(historyStore.markCopied('inserted')).toBe(false);
    expect(historyStore.markCopied('missing')).toBe(false);
  });

  it('追加的行提交后可由独立只读连接立即读取', () => {
    historyStore.append(entry('a', 0));

    expect(JSON.parse(storedEntries()).id).toBe('a');
    expect(historyStore.list().map((item) => item.id)).toEqual(['a']);
  });

  it('account.json 读不出来时一行都不压缩', () => {
    historyStore.applyRetention('forever');
    historyStore.append(entry('fresh', 1));
    historyStore.append(entry('old', 400));
    writeFileSync(accountFile('account.json'), '{"preferences": ');
    localData.unbind();
    localData.bind(OWNER);

    // It can revert to the default contract values (`30d`); compression doesn't work—it needs to distinguish between "read" and "revert to default".
    expect(accountStore.preferences().historyRetention).toBe(
      DEFAULT_MY_PREFERENCES.historyRetention,
    );
    expect(accountStore.storedPreferences()).toBeNull();

    historyStore.applyRetention(accountStore.storedPreferences()?.historyRetention ?? null);

    const text = storedEntries();

    expect(text).toContain('"old"');
    expect(text).toContain('"fresh"');
    historyStore.applyRetention('forever');
  });
});

it('升级保留自定义口述键，冲突的新入口禁用，旧历史仍可读取', () => {
  onPlatform('darwin');
  writeFileSync(
    deviceFile(),
    JSON.stringify({ voiceShortcut: ['Fn', 'Shift'], commandShortcut: ['F17'] }),
  );
  const settings = deviceStore.get();

  expect(settings.voiceShortcut).toEqual(['Fn', 'Shift']);
  expect(settings.translationShortcut).toBeNull();
  expect(settings.commandShortcut).toEqual(['F17']);
  expect(accountStore.preferences().translationLanguages).toEqual([]);
  historyStore.append({
    ...entry('legacy-command', 0),
    mode: 'command',
    command: { original: '原文', instruction: '精简' },
  });

  expect(historyStore.list()[0]).toMatchObject({
    id: 'legacy-command',
    mode: 'command',
    command: { original: '原文' },
  });
});

it('macOS Dev 逐项迁移旧默认，原子保存后重复读取不再变化', () => {
  onPlatform('darwin');
  profile.kind = 'development';
  writeFileSync(
    deviceFile(),
    JSON.stringify({
      voiceShortcut: ['LeftCommand'],
      translationShortcut: ['F9', 'LeftShift', 'LeftCommand'],
      commandShortcut: ['LeftCommand', 'LeftShift', 'F10'],
      translationLanguage: 'ja',
      futureField: 42,
    }),
  );

  expect(deviceStore.get()).toMatchObject({
    voiceShortcut: ['RightOption'],
    translationShortcut: ['RightOption', 'RightShift'],
    commandShortcut: ['RightOption', 'Space'],
    translationLanguage: 'ja',
    futureField: 42,
  });
  deviceStore.flush();
  const written = readFileSync(deviceFile(), 'utf8');

  expect(JSON.parse(written)).toMatchObject({
    voiceShortcut: ['RightOption'],
    translationShortcut: ['RightOption', 'RightShift'],
  });
  expect(deviceStore.get().commandShortcut).toEqual(['RightOption', 'Space']);
  deviceStore.flush();

  expect(readFileSync(deviceFile(), 'utf8')).toBe(written);
  const originalDirectory = userDataDir;
  const otherDirectory = mkdtempSync(path.join(tmpdir(), 'pressay-migration-reload-'));
  userDataDir = otherDirectory;
  deviceStore.get();
  userDataDir = originalDirectory;

  expect(deviceStore.get()).toMatchObject({
    voiceShortcut: ['RightOption'],
    translationShortcut: ['RightOption', 'RightShift'],
    commandShortcut: ['RightOption', 'Space'],
  });
  rmSync(otherDirectory, { recursive: true, force: true });
});
it('Dev 迁移保留自定义和禁用值，扩展默认不得挤掉自定义指令键', () => {
  onPlatform('darwin');
  profile.kind = 'development';
  writeFileSync(
    deviceFile(),
    JSON.stringify({
      voiceShortcut: ['F19'],
      translationShortcut: ['LeftCommand', 'LeftShift', 'F9'],
      commandShortcut: ['RightOption', 'RightShift'],
    }),
  );

  expect(deviceStore.get()).toMatchObject({
    voiceShortcut: ['F19'],
    translationShortcut: null,
    commandShortcut: ['RightOption', 'RightShift'],
  });
});
it('Dev 已禁用的扩展不被新默认重新启用', () => {
  profile.kind = 'development';
  writeFileSync(
    deviceFile(),
    JSON.stringify({ voiceShortcut: ['F19'], translationShortcut: null, commandShortcut: null }),
  );

  expect(deviceStore.get()).toMatchObject({
    voiceShortcut: ['F19'],
    translationShortcut: null,
    commandShortcut: null,
  });
});
it('Dev 新口述默认冲突时保留旧口述键，不能覆盖自定义翻译绑定', () => {
  onPlatform('darwin');
  profile.kind = 'development';
  writeFileSync(
    deviceFile(),
    JSON.stringify({ voiceShortcut: ['LeftCommand'], translationShortcut: ['RightOption'] }),
  );

  expect(deviceStore.get()).toMatchObject({
    voiceShortcut: ['LeftCommand'],
    translationShortcut: ['RightOption'],
    commandShortcut: ['RightOption', 'Space'],
  });
});
it('全新 Dev 使用右 Option 三模式；正式版原默认仍为 Fn', () => {
  onPlatform('darwin');
  profile.kind = 'development';

  expect(deviceStore.get()).toMatchObject({
    voiceShortcut: ['RightOption'],
    translationShortcut: ['RightOption', 'RightShift'],
    commandShortcut: ['RightOption', 'Space'],
  });
  deviceStore.update({ voiceShortcut: ['RightOption'] });
  deviceStore.flush();

  expect(JSON.parse(readFileSync(deviceFile(), 'utf8')).voiceShortcut).toEqual(['RightOption']);
});

it('production 默认仍为 Fn 三模式，不执行 Dev 迁移', () => {
  onPlatform('darwin');
  expect(deviceStore.get()).toMatchObject({
    voiceShortcut: ['Fn'],
    translationShortcut: ['Fn', 'LeftShift'],
    commandShortcut: ['Fn', 'Space'],
  });
  expect(() => deviceStore.update({ voiceShortcut: ['RightOption'] })).toThrow();
  expect(deviceStore.get().voiceShortcut).toEqual(['Fn']);
});

it('翻译目标属于账户，旧设备值不自动导入，待发补丁和重新登录保留账户自己的选择', () => {
  const USER = {
    id: '5e0c9c9a-1b7d-4f7e-8a3c-2d4b6f8a0c1e',
    email: 'storage@example.com',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
  writeFileSync(
    deviceFile(),
    JSON.stringify({ translationLanguage: 'ja', translationLanguages: ['ja'] }),
  );
  accountStore.seedIdentity(USER);

  expect(accountStore.preferences().translationLanguages).toEqual([]);
  accountStore.applyLocalPatch({ translationLanguages: ['ja', 'en-US'] });

  expect(accountStore.pendingPatch()).toEqual({
    translationLanguages: ['ja', 'en-US'],
    lastTranslationLanguage: 'ja',
  });
  localData.unbind();
  localData.bind(OWNER);

  expect(accountStore.preferences().translationLanguages).toEqual(['ja', 'en-US']);
  accountStore.applyLocalPatch({ translationLanguages: ['en-US'] });

  expect(accountStore.preferences().translationLanguages).toEqual(['en-US']);
  expect(accountStore.preferences().lastTranslationLanguage).toBe('en-US');
  localData.unbind();
  localData.bind('other-owner');

  expect(accountStore.preferences().translationLanguages).toEqual([]);
  expect(accountStore.preferences().lastTranslationLanguage).toBeNull();
  localData.unbind();
  localData.bind(OWNER);

  expect(accountStore.preferences().translationLanguages).toEqual(['en-US']);
});
