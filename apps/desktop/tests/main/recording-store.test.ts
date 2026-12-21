import { DatabaseSync } from 'node:sqlite';
import { SPEECH_FLOW_MAX_RUN_MS, SPEECH_RECORDING_MAX_SAMPLES } from '@pressay/contracts';
import { inspectRecordingAudio } from '../../src/main/audio/recording-audio.js';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  truncateSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  createOwnerEpoch,
  RECORDING_CAPACITY_BYTES,
  RECORDING_MAX_AUDIO_BYTES,
  RECORDING_MAX_PCM_BYTES,
} from '@pressay/local-storage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
vi.mock('electron', () => ({ app: { getPath: () => '/unused', getVersion: () => '0.0.0-test' } }));
vi.mock('../../src/main/diagnostics/logger.js', () => ({
  logger: { event: vi.fn(), log: vi.fn() },
}));
const { RecordingStore } = await import('../../src/main/storage/recording-store.js');
let root: string;
let store: InstanceType<typeof RecordingStore>;
let now = Date.now();
const DAY_MS = 86_400_000;
const RECORDING_RETENTION_MS = 7 * DAY_MS;
const setRetention = (value: string, directory = root) =>
  writeFileSync(
    path.join(directory, 'account.json'),
    JSON.stringify({ preferences: { historyRetention: value } }),
  );
const epoch = createOwnerEpoch();
beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'pressay-recording-'));
  epoch.bind('owner');
  now = Date.now();
  setRetention('7d');
  store = new RecordingStore({ directory: root, guard: () => epoch.guard() }, () => now);
});
afterEach(() => {
  store.closeAll();
  rmSync(root, { recursive: true, force: true });
});
const audioPath = (id: string) => path.join(root, 'recordings', id, 'audio.ogg');
function metadata(id: string, replacement?: string): string {
  const db = new DatabaseSync(path.join(root, 'account.sqlite'));
  try {
    if (replacement !== undefined)
      db.prepare('UPDATE history SET audio_metadata=? WHERE id=?').run(replacement, id);
    return String(
      db.prepare('SELECT audio_metadata FROM history WHERE id=?').get(id)?.audio_metadata,
    );
  } finally {
    db.close();
  }
}
it.each([
  ['1d', 1],
  ['7d', 7],
  ['30d', 30],
] as const)(
  '[pressay-rf-2026-10-25-2] 音频随历史保留选项 %s 到期，恢复与重启不续期',
  (retention, days) => {
    setRetention(retention);
    const created = now;
    const id = randomUUID();
    store.begin(id, 'dictation');
    store.append(id, 0, new Uint8Array(640));
    store.seal(id, true);
    now += days * DAY_MS - 1;
    store.recovered(id, '恢复文字');
    const restarted = new RecordingStore(
      { directory: root, guard: () => epoch.guard() },
      () => now,
    );

    expect(restarted.readPlaybackAudio(id)?.expiresAt).toBe(
      new Date(created + days * DAY_MS).toISOString(),
    );
    expect(restarted.readPlaybackAudio(id)).not.toBeNull();
    now += 1;
    restarted.sweepExpired();

    expect(restarted.list()).toEqual([]);
    expect(existsSync(audioPath(id))).toBe(false);
  },
);
it('[pressay-rf-2026-10-25-2] 延长与缩短保留期从创建时刻重算，忽略旧七天快照', () => {
  const created = now;
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.append(id, 0, new Uint8Array(640));
  store.seal(id, true);
  setRetention('30d');
  now += 8 * DAY_MS;
  store.sweepExpired();

  expect(store.readPlaybackAudio(id)?.expiresAt).toBe(
    new Date(created + 30 * DAY_MS).toISOString(),
  );
  expect(store.readPlaybackAudio(id)).not.toBeNull();
  setRetention('1d');
  store.sweepExpired();

  expect(existsSync(audioPath(id))).toBe(false);
  setRetention('forever');

  expect(store.list()).toEqual([]);
});
it('[pressay-rf-2026-10-25-2] 永久保留跨重启可回听和恢复，坏元数据不按七天删除', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.append(id, 0, new Uint8Array(640));
  store.seal(id, true);
  const broken = randomUUID();
  store.begin(broken, 'dictation');
  store.seal(broken, true);
  metadata(broken, '{broken');
  setRetention('forever');
  now += 365 * DAY_MS;
  const restarted = new RecordingStore({ directory: root, guard: () => epoch.guard() }, () => now);
  restarted.sweepExpired();
  restarted.recovered(id, '仍可恢复');

  expect(restarted.list()).toMatchObject([{ id, recoveredText: '仍可恢复' }]);
  expect(restarted.readPlaybackAudio(id)?.expiresAt).toBeNull();
  expect(metadata(broken)).toBe('{broken');
});
it('[pressay-rf-2026-10-25-2] 从不保存立即删除已封口和正在录制的音频，后续采音不落盘', () => {
  const sealed = randomUUID();
  store.begin(sealed, 'dictation');
  store.append(sealed, 0, new Uint8Array(640));
  store.seal(sealed, true);
  store.recovered(sealed, '待清除文字');
  const active = randomUUID();
  store.begin(active, 'command');
  store.append(active, 0, new Uint8Array(640));
  setRetention('none');
  store.sweepExpired();

  expect(existsSync(audioPath(sealed))).toBe(false);
  expect(existsSync(audioPath(active))).toBe(false);
  expect(() => store.append(active, 1, new Uint8Array(640))).not.toThrow();
  expect(store.seal(active, true)).toBeNull();
  const next = randomUUID();
  store.begin(next, 'dictation');
  store.append(next, 0, new Uint8Array(640));

  expect(store.seal(next, true)).toBeNull();
  expect(existsSync(audioPath(next))).toBe(false);
  expect(store.list()).toEqual([]);
});
it.each([
  { scenario: '初始不保存', initialNone: true },
  { scenario: '初始永久保存', initialNone: false },
])(
  '[pressay-rf-2026-10-25-2] 不保存后本轮不再写入，改回永久也能正常封口（$scenario）',
  ({ initialNone }) => {
    const id = randomUUID();
    if (initialNone) setRetention('none');
    store.begin(id, 'dictation');
    store.append(id, 0, new Uint8Array(640));
    setRetention('none');
    store.sweepExpired();
    setRetention('forever');

    expect(() => store.append(id, 1, new Uint8Array(640))).not.toThrow();
    expect(store.isRetentionDisabled(id)).toBe(true);
    expect(store.seal(id, true)).toBeNull();
    expect(existsSync(audioPath(id))).toBe(false);
    expect(store.isRetentionDisabled(id)).toBe(false);
    const next = randomUUID();
    store.begin(next, 'dictation');
    store.append(next, 0, new Uint8Array(640));
    store.seal(next, true);

    expect(store.readPlaybackAudio(next)).not.toBeNull();
  },
);
it('[pressay-rf-2026-10-25-2] 不保存的在途状态不能跨同账户重登沿用', () => {
  const id = randomUUID();
  setRetention('none');
  store.begin(id, 'dictation');
  setRetention('forever');
  epoch.bind('owner');

  expect(store.isRetentionDisabled(id)).toBe(false);
  expect(() => store.append(id, 0, new Uint8Array(640))).toThrow('ownership');
  store.closeAll();

  expect(store.seal(id, true)).toBeNull();
});
it.each(['missing', 'broken', 'unknown', 'identity-only'])(
  '[pressay-rf-2026-10-25-2] 保留偏好不可用 %s 时不按默认值或旧期限误删',
  (variant) => {
    const id = randomUUID();
    store.begin(id, 'dictation');
    store.append(id, 0, new Uint8Array(640));
    store.seal(id, true);
    const file = path.join(root, 'account.json');
    if (variant === 'missing') rmSync(file);
    else if (variant === 'broken') writeFileSync(file, '{broken');
    else if (variant === 'identity-only') writeFileSync(file, '{}');
    else setRetention('unsupported');
    now += 365 * DAY_MS;
    store.sweepExpired();

    expect(store.list()).toMatchObject([{ id }]);
    expect(existsSync(audioPath(id))).toBe(true);
  },
);
it('[pressay-rf-2026-10-25-2] 离线本地修改优先，未登录扫描分别遵循各账户保留选项', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.append(id, 0, new Uint8Array(640));
  store.seal(id, true);
  writeFileSync(
    path.join(root, 'account.json'),
    JSON.stringify({
      preferences: { historyRetention: '7d' },
      pendingPatch: { historyRetention: 'forever' },
    }),
  );
  const other = path.join(root, 'other-owner');
  const secondStore = new RecordingStore(
    { directory: other, guard: () => epoch.guard() },
    () => now,
  );
  const second = randomUUID();
  secondStore.begin(second, 'dictation');
  secondStore.seal(second, true);
  setRetention('1d', other);
  now += 8 * DAY_MS;
  const offline = new RecordingStore(
    { directory: null, directories: () => [root, other], guard: () => epoch.guard() },
    () => now,
  );
  offline.sweepExpired();

  expect(existsSync(audioPath(id))).toBe(true);
  expect(existsSync(path.join(other, 'recordings', second))).toBe(false);
});
it('[pressay-rf-2026-10-25-2] 账户切换封口沿用录音所属账户的保留设置', () => {
  let currentDirectory = root;
  const switching = new RecordingStore(
    {
      get directory() {
        return currentDirectory;
      },
      guard: () => epoch.guard(),
    },
    () => now,
  );
  const id = randomUUID();
  switching.begin(id, 'dictation');
  switching.append(id, 0, new Uint8Array(640));
  currentDirectory = path.join(root, 'other-owner');
  const other = new RecordingStore(
    { directory: currentDirectory, guard: () => epoch.guard() },
    () => now,
  );
  const otherId = randomUUID();
  other.begin(otherId, 'dictation');
  other.seal(otherId, true);
  setRetention('none', currentDirectory);
  switching.closeAll();
  currentDirectory = root;

  expect(switching.get(id)).toMatchObject({ state: 'incomplete', sampleCount: 320 });
  expect(switching.readPlaybackAudio(id)).not.toBeNull();
});
it('备份排除失败不创建音频，成功后仅对同一目录身份复用确认', () => {
  const protectDirectory = vi.fn().mockImplementationOnce(() => {
    throw new Error('backup exclusion failed');
  });
  const protectedStore = new RecordingStore({
    directory: root,
    guard: () => epoch.guard(),
    protectDirectory,
  });
  const failedId = randomUUID();

  expect(() => protectedStore.begin(failedId, 'dictation')).toThrow('backup exclusion failed');
  expect(existsSync(audioPath(failedId))).toBe(false);
  const firstId = randomUUID();
  protectedStore.begin(firstId, 'dictation');
  protectedStore.closeAll();

  expect(protectDirectory).toHaveBeenCalledTimes(2);
  const secondId = randomUUID();
  protectedStore.begin(secondId, 'dictation');
  protectedStore.closeAll();

  expect(protectDirectory).toHaveBeenCalledTimes(2);
  rmSync(path.join(root, 'recordings'), { recursive: true });
  protectedStore.begin(randomUUID(), 'dictation');
  protectedStore.closeAll();

  expect(protectDirectory).toHaveBeenCalledTimes(3);
});
describe('完整录音落盘与恢复', () => {
  it('单段录音接受统一时长上限，拒绝追加并保留已有音频，读取拒绝超限元数据', () => {
    const id = randomUUID();
    store.begin(id, 'dictation');
    for (let sequence = 0; sequence < SPEECH_FLOW_MAX_RUN_MS / 1_000; sequence++)
      store.append(id, sequence, new Uint8Array(32000));
    // Reuse the same recording to verify the overlimit protection; if rejected, it will be marked as incomplete, but the fully recorded version can still be listened to.
    expect(() => store.append(id, SPEECH_FLOW_MAX_RUN_MS / 1_000, new Uint8Array(2))).toThrow(
      'Recording continuity lost',
    );
    expect(store.get(id)).toMatchObject({
      state: 'incomplete',
      sampleCount: SPEECH_RECORDING_MAX_SAMPLES,
    });
    const playback = store.readPlaybackAudio(id)!;

    expect(inspectRecordingAudio(playback.bytes).sampleCount).toBe(SPEECH_RECORDING_MAX_SAMPLES);
    expect(playback.bytes.byteLength).toBeLessThan(RECORDING_MAX_PCM_BYTES);

    const manifest = JSON.parse(metadata(id));
    metadata(id, JSON.stringify({ ...manifest, sampleCount: SPEECH_RECORDING_MAX_SAMPLES + 1 }));

    expect(store.get(id)).toBeNull();
    expect(store.list().map((row) => row.id)).not.toContain(id);
    expect(store.readPlaybackAudio(id)).toBeNull();
    expect(existsSync(audioPath(id))).toBe(true);
  });
  it('整段文字与尝试身份跨重启保留，恢复不延长音频期限', () => {
    const id = randomUUID();
    store.begin(id, 'dictation');
    store.append(id, 0, new Uint8Array(32000));
    store.seal(id, true);
    const requestId = randomUUID();
    const expiresAt = store.readPlaybackAudio(id)!.expiresAt;
    store.update(id, { attemptRequestId: requestId });
    store.recovered(id, '完整录音文字');
    const restarted = new RecordingStore(
      { directory: root, guard: () => epoch.guard() },
      () => now,
    );

    expect(restarted.get(id)).toMatchObject({
      attemptRequestId: requestId,
      state: 'recovered',
      recoveredText: '完整录音文字',
    });
    expect(restarted.readPlaybackAudio(id)?.expiresAt).toBe(expiresAt);
  });
  it('无单词结论跨重启保留，音频与期限不变，已有文字不会被判空覆盖', () => {
    const id = randomUUID();
    store.begin(id, 'dictation');
    store.append(id, 0, new Uint8Array([1, 2, 3, 4]));
    store.seal(id, true);
    const original = readFileSync(audioPath(id));
    const expiresAt = store.readPlaybackAudio(id)!.expiresAt;
    store.markNoSpeech(id);
    const restarted = new RecordingStore(
      { directory: root, guard: () => epoch.guard() },
      () => now,
    );

    expect(restarted.list()[0]).toMatchObject({ noSpeech: true });
    expect(restarted.readPlaybackAudio(id)?.expiresAt).toBe(expiresAt);
    expect(restarted.readPlaybackAudio(id)?.bytes).toEqual(new Uint8Array(original));
    restarted.recovered(id, '已经存在的文字');
    restarted.markNoSpeech(id);

    expect(restarted.get(id)).toMatchObject({ noSpeech: false, recoveredText: '已经存在的文字' });
    expect(() => restarted.markNoSpeech(randomUUID())).not.toThrow();
    now += RECORDING_RETENTION_MS;

    expect(restarted.list()).toEqual([]);
    expect(existsSync(audioPath(id))).toBe(false);
  });
  it('追加真实PCM后封口，Ogg/Opus granule扣除延迟与padding后等于真实采样数', () => {
    const id = randomUUID();
    store.begin(id, 'dictation');
    store.append(id, 0, new Uint8Array([1, 2, 3, 4]));
    store.append(id, 1, new Uint8Array([5, 6]));
    const manifest = store.seal(id, true)!;
    const wav = readFileSync(audioPath(id));

    expect(manifest).toMatchObject({ state: 'sealed', sampleCount: 3 });
    expect(manifest.sha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(wav.toString('ascii', 0, 4)).toBe('OggS');
    expect(inspectRecordingAudio(wav)).toMatchObject({
      sampleCount: 3,
      sealed: true,
      byteLength: wav.length,
    });
  });
  it('IPC丢帧不能标完整，账户代次变化拒绝后续写入', () => {
    const id = randomUUID();
    store.begin(id, 'command');
    store.append(id, 0, new Uint8Array(640));

    expect(() => store.append(id, 2, new Uint8Array(640))).toThrow('continuity');
    expect(store.get(id)?.state).toBe('incomplete');
    const next = randomUUID();
    store.begin(next, 'dictation');
    epoch.bind('owner');

    expect(() => store.append(next, 0, new Uint8Array(640))).toThrow('ownership');
  });
  it('renderer失效时Main主动封口保留录音，并拒绝迟到写入', () => {
    const id = randomUUID();
    store.begin(id, 'dictation');
    store.append(id, 0, new Uint8Array(640));
    store.interrupt(id);

    expect(store.get(id)).toMatchObject({ state: 'incomplete', sampleCount: 320 });
    expect(inspectRecordingAudio(readFileSync(audioPath(id))).sampleCount).toBe(320);
    expect(() => store.append(id, 1, new Uint8Array(640))).toThrow('ownership');
  });
  it('重启后的capturing残件按Ogg granule修复采样数，始终标不完整', () => {
    const id = randomUUID();
    store.begin(id, 'dictation');
    store.append(id, 0, new Uint8Array(640));
    store.closeAll();

    metadata(id, JSON.stringify({ ...store.get(id), state: 'capturing', sampleCount: 0 }));
    const restarted = new RecordingStore(
      { directory: root, guard: () => epoch.guard() },
      () => now,
    );

    expect(restarted.list()[0]).toMatchObject({ state: 'incomplete', sampleCount: 320 });
    expect(inspectRecordingAudio(readFileSync(audioPath(id))).sampleCount).toBe(320);
  });
  it('恢复文字后音频仍可回听，按七天历史选项清除且恢复不续期', () => {
    const id = randomUUID();
    store.begin(id, 'dictation');
    store.append(id, 0, new Uint8Array(640));
    store.seal(id, true);
    const original = readFileSync(audioPath(id));
    const expiresAt = store.readPlaybackAudio(id)!.expiresAt;
    now += RECORDING_RETENTION_MS - 1;
    store.recovered(id, '完整文字');

    expect(readFileSync(audioPath(id))).toEqual(original);
    expect(store.readPlaybackAudio(id)?.expiresAt).toBe(expiresAt);
    expect(store.readPlaybackAudio(id)?.bytes).toEqual(new Uint8Array(original));
    expect(store.get(id)).toMatchObject({ state: 'recovered', recoveredText: '完整文字' });
    now += 1;

    expect(store.list()).toEqual([]);
    expect(existsSync(audioPath(id))).toBe(false);
  });
});

it('损坏manifest不覆盖原字节，保守期限后清除残留音频避免永久占满空间', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.append(id, 0, new Uint8Array(640));
  store.seal(id, true);
  const directory = path.join(root, 'recordings', id);
  metadata(id, '{broken');

  expect(store.list()).toEqual([]);
  expect(existsSync(audioPath(id))).toBe(true);
  expect(metadata(id)).toBe('{broken');
  const older = new Date(now - RECORDING_RETENTION_MS - 1);
  for (const file of [directory, audioPath(id)]) utimesSync(file, older, older);
  store.list();

  expect(existsSync(directory)).toBe(false);
});

it('未登录时仍清理所有账户过期录音，未过期内容保留', () => {
  const first = randomUUID();
  store.begin(first, 'dictation');
  store.append(first, 0, new Uint8Array(640));
  store.seal(first, true);
  const other = path.join(root, 'other-owner');
  const secondStore = new RecordingStore(
    { directory: other, guard: () => epoch.guard() },
    () => now,
  );
  now += RECORDING_RETENTION_MS + 1;
  const second = randomUUID();
  secondStore.begin(second, 'dictation');
  secondStore.append(second, 0, new Uint8Array(640));
  secondStore.seal(second, true);
  setRetention('30d', other);
  const offline = new RecordingStore(
    { directory: null, directories: () => [root, other], guard: () => epoch.guard() },
    () => now,
  );
  offline.sweepExpired();

  expect(existsSync(audioPath(first))).toBe(false);
  expect(existsSync(path.join(other, 'recordings', second, 'audio.ogg'))).toBe(true);
});

it('回听只列出封口后的实际非空文件，返回Ogg/Opus字节且不延长期限', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.append(id, 0, new Uint8Array([1, 2]));

  expect(store.listPlayable()).toEqual([]);
  expect(store.readPlaybackAudio(id)).toBeNull();
  store.seal(id, true);
  const expiresAt = store.readPlaybackAudio(id)!.expiresAt;

  expect(store.listPlayable()).toEqual([{ id, expiresAt }]);
  expect(store.readPlaybackAudio(id)).toEqual({
    bytes: new Uint8Array(readFileSync(audioPath(id))),
    expiresAt,
  });
  expect(store.readPlaybackAudio(id)?.expiresAt).toBe(expiresAt);
  rmSync(audioPath(id));

  expect(store.listPlayable()).toEqual([]);
  expect(store.readPlaybackAudio(id)).toBeNull();
});
it('回听到期即拒绝并清除文件，恢复后的录音保留到原期限', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.append(id, 0, new Uint8Array(640));
  store.seal(id, true);
  now += RECORDING_RETENTION_MS;

  expect(store.readPlaybackAudio(id)).toBeNull();
  expect(existsSync(audioPath(id))).toBe(false);
  const next = randomUUID();
  store.begin(next, 'dictation');
  store.append(next, 0, new Uint8Array(640));
  store.seal(next, true);
  const snapshots: unknown[] = [];
  store.on('changed', () => snapshots.push(store.listPlayable()));
  store.recovered(next, '已恢复');

  expect(snapshots.at(-1)).toEqual([
    { id: next, expiresAt: store.readPlaybackAudio(next)!.expiresAt },
  ]);
  expect(inspectRecordingAudio(store.readPlaybackAudio(next)!.bytes).sampleCount).toBe(320);
  now += RECORDING_RETENTION_MS;

  expect(store.readPlaybackAudio(next)).toBeNull();
  expect(existsSync(audioPath(next))).toBe(false);
});
it('拒绝空文件、损坏长度、非法身份与未登录或其他账户的回听', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.seal(id, true);

  expect(store.listPlayable()).toEqual([]);
  writeFileSync(audioPath(id), new Uint8Array(45));

  expect(store.readPlaybackAudio(id)).toBeNull();
  expect(store.readPlaybackAudio('../audio')).toBeNull();
  const next = randomUUID();
  store.begin(next, 'dictation');
  store.append(next, 0, new Uint8Array(640));
  store.seal(next, true);
  const other = new RecordingStore({
    directory: path.join(root, 'other'),
    guard: () => epoch.guard(),
  });

  expect(other.readPlaybackAudio(next)).toBeNull();
  epoch.bind(null);

  expect(store.listPlayable()).toEqual([]);
  expect(store.readPlaybackAudio(next)).toBeNull();
});

it('取消标记跨重启保留，恢复后清除且不延长所选期限，旧残件不推断取消', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.append(id, 0, new Uint8Array(640));

  expect(store.get(id)?.cancelled).toBeUndefined();
  store.markCancelled(id);
  store.interrupt(id);
  const expiresAt = store.readPlaybackAudio(id)!.expiresAt;
  const restarted = new RecordingStore({ directory: root, guard: () => epoch.guard() }, () => now);

  expect(restarted.list()[0]).toMatchObject({ cancelled: true });
  expect(restarted.readPlaybackAudio(id)?.expiresAt).toBe(expiresAt);
  restarted.recovered(id, '恢复文字');

  expect(restarted.get(id)).toMatchObject({ cancelled: false, recoveredText: '恢复文字' });
  expect(restarted.readPlaybackAudio(id)?.expiresAt).toBe(expiresAt);
  expect(restarted.readPlaybackAudio(id)).not.toBeNull();
  now += RECORDING_RETENTION_MS;

  expect(restarted.list()).toEqual([]);
  expect(() => restarted.markCancelled(randomUUID())).not.toThrow();
});

it('取消状态写盘失败仍完成封口，不阻止取消退场或销毁录音', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.append(id, 0, new Uint8Array(640));
  vi.spyOn(store, 'update').mockImplementationOnce(() => {
    throw new Error('disk unavailable');
  });

  expect(() => store.markCancelled(id)).not.toThrow();
  expect(store.get(id)).toMatchObject({ state: 'incomplete', sampleCount: 320 });
  expect(store.readPlaybackAudio(id)).not.toBeNull();
});

function developmentWave(samples: number): Buffer {
  const bytes = Buffer.alloc(44 + samples * 2);
  bytes.write('RIFF');
  bytes.writeUInt32LE(bytes.length - 8, 4);
  bytes.write('WAVEfmt ', 8);
  bytes.writeUInt32LE(16, 16);
  bytes.writeUInt16LE(1, 20);
  bytes.writeUInt16LE(1, 22);
  bytes.writeUInt32LE(16000, 24);
  bytes.writeUInt32LE(32000, 28);
  bytes.writeUInt16LE(2, 32);
  bytes.writeUInt16LE(16, 34);
  bytes.write('data', 36);
  bytes.writeUInt32LE(samples * 2, 40);
  return bytes;
}
it('Dev旧WAV转换成功保留真实采样数、文字和期限，清除旧任务并删除WAV；失败保全来源', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.append(id, 0, new Uint8Array(642));
  store.seal(id, true);
  store.recovered(id, '已有文字');
  const oldAttempt = randomUUID();
  store.update(id, { taskId: randomUUID(), attemptRequestId: oldAttempt });
  const expiresAt = store.readPlaybackAudio(id)!.expiresAt;
  const legacy = path.join(root, 'recordings', id, 'audio.wav');
  writeFileSync(legacy, developmentWave(321));
  rmSync(audioPath(id));
  const dev = new RecordingStore(
    { directory: root, guard: () => epoch.guard(), migrateLegacy: true },
    () => now,
  );

  expect(dev.list()[0]).toMatchObject({ sampleCount: 321, recoveredText: '已有文字' });
  expect(dev.readPlaybackAudio(id)?.expiresAt).toBe(expiresAt);
  expect(dev.get(id)?.taskId).toBeUndefined();
  expect(dev.get(id)?.attemptRequestId).toMatch(/^[a-f0-9-]{36}$/u);
  expect(dev.get(id)?.attemptRequestId).not.toBe(oldAttempt);
  expect(inspectRecordingAudio(dev.readPlaybackAudio(id)!.bytes).sampleCount).toBe(321);
  expect(existsSync(legacy)).toBe(false);
  const bad = randomUUID();
  store.begin(bad, 'command');
  store.seal(bad, true);
  writeFileSync(path.join(root, 'recordings', bad, 'audio.wav'), 'broken');

  expect(dev.list().map((row) => row.id)).toEqual([id]);
  expect(dev.get(bad)?.id).toBe(bad);
  expect(readFileSync(path.join(root, 'recordings', bad, 'audio.wav'), 'utf8')).toBe('broken');
});
it('生产路径不转换开发WAV，切换到其他账户不消费旧音频', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.seal(id, true);
  const legacy = path.join(root, 'recordings', id, 'audio.wav');
  writeFileSync(legacy, developmentWave(16000));
  rmSync(audioPath(id));
  store.list();

  expect(existsSync(legacy)).toBe(true);
  expect(existsSync(audioPath(id))).toBe(false);
  const other = new RecordingStore({
    directory: path.join(root, 'other'),
    guard: () => epoch.guard(),
    migrateLegacy: true,
  });

  expect(other.list()).toEqual([]);
  expect(existsSync(legacy)).toBe(true);
});

it('崩溃留下半页时只保留连续完整Ogg页，不把尚未编码的尾音伪称完整', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  for (let seq = 0; seq < 4; seq++) store.append(id, seq, new Uint8Array(32_000));
  const beforeDrain = readFileSync(audioPath(id));
  store.closeAll();
  const truncated = beforeDrain.subarray(0, beforeDrain.length - 3);
  writeFileSync(audioPath(id), truncated);

  metadata(id, JSON.stringify({ ...store.get(id), state: 'capturing', sampleCount: 0 }));
  const restarted = new RecordingStore({ directory: root, guard: () => epoch.guard() }, () => now);
  const manifest = restarted.list()[0]!;

  expect(manifest.state).toBe('incomplete');
  expect(manifest.sampleCount).toBeGreaterThan(0);
  expect(manifest.sampleCount).toBeLessThan(4 * 16_000);
  expect(restarted.readAudio(id).length).toBeLessThan(truncated.length);
  expect(inspectRecordingAudio(restarted.readAudio(id), true).sampleCount).toBe(
    manifest.sampleCount,
  );
  expect(restarted.readPlaybackAudio(id)).not.toBeNull();
  for (const text of ['', '第二次转录']) {
    restarted.recovered(id, text);
    expect(restarted.get(id)).toMatchObject({ state: 'incomplete', recoveredText: text });
    expect(restarted.readPlaybackAudio(id)).not.toBeNull();
  }
  // Older builds changed the marker even though recovery never wrote an end page.
  metadata(id, JSON.stringify({ ...restarted.get(id), state: 'recovered' }));
  expect(restarted.readPlaybackAudio(id)).not.toBeNull();
  writeFileSync(audioPath(id), truncated);
  expect(restarted.readPlaybackAudio(id)).toBeNull();
});

it('允许保留正式历史时，练习音频和文件恢复文字仍只存在于本轮内存', () => {
  const id = randomUUID();
  store.begin(id, 'translation', 'memory-only');
  store.append(id, 0, new Uint8Array(640));
  expect(store.seal(id, true)).toMatchObject({ state: 'sealed', inputMode: 'translation' });
  store.recovered(id, '练习例句');
  expect(store.get(id)?.recoveredText).toBe('练习例句');
  expect(store.list()).toEqual([]);
  expect(existsSync(audioPath(id))).toBe(false);
  store.discardTransient(id);
  expect(store.get(id)).toBeNull();
});

it('翻译录音中止后重启仍能区分翻译与普通口述', () => {
  const id = randomUUID();
  store.begin(id, 'translation');
  store.append(id, 0, new Uint8Array(640));
  store.markCancelled(id);
  const restarted = new RecordingStore({ directory: root, guard: () => epoch.guard() }, () => now);
  expect(restarted.list()).toMatchObject([
    { id, mode: 'dictation', inputMode: 'translation', cancelled: true },
  ]);
});

it.each(['stereo-16k', 'mono-24k'])(
  '存储读取校验由Pressay执行，拒绝不符产品格式的录音：%s',
  (fixture) => {
    const id = randomUUID();
    store.begin(id, 'dictation');
    store.append(id, 0, new Uint8Array(32_000));
    store.seal(id, true);
    const bytes = readFileSync(
      new URL(`../fixtures/recording-formats/${fixture}.ogg`, import.meta.url),
    );
    writeFileSync(audioPath(id), bytes);

    const manifest = JSON.parse(metadata(id));
    metadata(
      id,
      JSON.stringify({ ...manifest, sha256: createHash('sha256').update(bytes).digest('hex') }),
    );

    expect(store.readPlaybackAudio(id)).toBeNull();
    expect(existsSync(audioPath(id))).toBe(true);
  },
);

it('录音JSON只保存事实字段，删除期限仅在回听IPC中实时计算', () => {
  const created = now;
  const id = randomUUID();
  store.begin(id, 'dictation');

  const read = () => JSON.parse(metadata(id));

  expect(read()).not.toHaveProperty('expiresAt');
  expect(read()).not.toHaveProperty('previousTaskIds');
  expect(read()).not.toHaveProperty('retryCount');
  store.append(id, 0, new Uint8Array(640));
  store.seal(id, true);
  store.update(id, { taskId: randomUUID() });
  store.recovered(id, '完整文字');

  expect(read()).toMatchObject({ createdAt: new Date(created).toISOString() });
  expect(read()).not.toHaveProperty('expiresAt');
  expect(read()).not.toHaveProperty('previousTaskIds');
  expect(read()).not.toHaveProperty('retryCount');
  expect(store.get(id)).not.toHaveProperty('expiresAt');
  expect(store.readPlaybackAudio(id)?.expiresAt).toBe(new Date(created + 7 * DAY_MS).toISOString());
  setRetention('forever');

  expect(store.readPlaybackAudio(id)?.expiresAt).toBeNull();
});
it('读取录音JSON不回写，后续更新与重启保留未知字段和音频', () => {
  const created = now;
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.append(id, 0, new Uint8Array(640));
  store.seal(id, true);

  const manifest = JSON.parse(metadata(id));
  const persisted = JSON.stringify({ ...manifest, future: true }, null, 2);
  metadata(id, persisted);
  const audio = readFileSync(audioPath(id));
  setRetention('30d');
  now += 8 * DAY_MS;

  expect(store.get(id)).toMatchObject({ future: true });
  expect(metadata(id)).toBe(persisted);
  store.update(id, { taskId: randomUUID() });

  expect(JSON.parse(metadata(id))).toMatchObject({ future: true });
  const restarted = new RecordingStore({ directory: root, guard: () => epoch.guard() }, () => now);

  expect(restarted.get(id)).toMatchObject({ future: true });
  expect(restarted.readPlaybackAudio(id)?.expiresAt).toBe(
    new Date(created + 30 * DAY_MS).toISOString(),
  );
  expect(readFileSync(audioPath(id))).toEqual(audio);
});

it('诊断时长从音频容器读取，排除编码 padding，不信 manifest 或墙钟', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.append(id, 0, new Uint8Array(16001 * 2));

  expect(store.audioDurationMs(id)).toBeNull();
  store.seal(id, true);
  now += 60_000;

  metadata(id, JSON.stringify({ ...store.get(id), sampleCount: 32000 }));

  expect(store.audioDurationMs(id)).toBe(1000);
  writeFileSync(audioPath(id), 'invalid');

  expect(store.audioDurationMs(id)).toBeNull();
  expect(store.audioDurationMs(randomUUID())).toBeNull();
});
it('零采样音频保留零时长，不保存及过期音频不猜时长', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.seal(id, true);

  expect(store.audioDurationMs(id)).toBe(0);
  setRetention('none');

  expect(store.audioDurationMs(id)).toBeNull();
  setRetention('7d');
  const next = randomUUID();
  store.begin(next, 'dictation');
  store.seal(next, true);
  now += 8 * DAY_MS;

  expect(store.audioDurationMs(next)).toBeNull();
});

it('通知恢复资格以真实音频、状态与当前期限为准，不承诺空文件或已完成结果', () => {
  const id = randomUUID();
  store.begin(id, 'dictation');
  store.append(id, 0, new Uint8Array(640));

  expect(store.canRecover(id)).toBe(false);
  store.seal(id, false);

  expect(store.canRecover(id)).toBe(true);
  store.recovered(id, '已有结果');

  expect(store.canRecover(id)).toBe(false);
  const empty = randomUUID();
  store.begin(empty, 'dictation');
  store.seal(empty, false);

  expect(store.canRecover(empty)).toBe(false);
  const expires = randomUUID();
  store.begin(expires, 'dictation');
  store.append(expires, 0, new Uint8Array(640));
  store.seal(expires, false);
  now += 8 * DAY_MS;

  expect(store.canRecover(expires)).toBe(false);
});

it('关闭历史时内存录音可供本次备用识别，结束与换号后释放', () => {
  setRetention('none');
  const id = randomUUID();
  store.begin(id, 'dictation', 'allow-transient');
  store.append(id, 0, new Uint8Array(640));

  expect(store.seal(id, true)).toMatchObject({ state: 'sealed', sampleCount: 320 });
  expect(store.readAudio(id).subarray(0, 4).toString()).toBe('OggS');
  expect(existsSync(audioPath(id))).toBe(false);
  expect(store.list()).toEqual([]);
  expect(store.readPlaybackAudio(id)).toBeNull();
  store.discardTransient(id);

  expect(store.get(id)).toBeNull();
  const second = randomUUID();
  store.begin(second, 'dictation', 'allow-transient');
  store.append(second, 0, new Uint8Array(640));
  epoch.bind('another');

  expect(store.seal(second, true)).toBeNull();
  expect(store.get(second)).toBeNull();
});

it.each([0, 1_000, 10_000])(
  '永久保留的 %i 条清单，回听列表只开一个事务且不逐条查库',
  async (size) => {
    const { withAccountDatabase } = await import('../../src/main/storage/account-sqlite.js');
    setRetention('forever');
    withAccountDatabase(root, (store) => {
      const insert = store.db.prepare(
        'INSERT INTO history(id,audio_local_path,audio_metadata) VALUES(?,?,?)',
      );
      for (let index = 0; index < size; index++) {
        const id = randomUUID();
        insert.run(
          id,
          `recordings/${id}/audio.ogg`,
          JSON.stringify({
            version: 1,
            id,
            state: 'sealed',
            createdAt: new Date(now).toISOString(),
            mode: 'dictation',
            sampleCount: 320,
          }),
        );
      }
    });
    const operations = vi.spyOn(DatabaseSync.prototype, 'exec');
    const get = vi.spyOn(store, 'get');
    try {
      expect(store.listPlayable()).toEqual([]);
      expect(get).not.toHaveBeenCalled();
      expect(operations.mock.calls.filter(([sql]) => sql === 'BEGIN IMMEDIATE')).toHaveLength(1);
    } finally {
      operations.mockRestore();
      get.mockRestore();
    }
  },
);

it('连续两次开录不遍历历史，首次统计容量后不再扫描全部账户', () => {
  const directories = vi.fn(() => [root]);
  const warmed = new RecordingStore(
    { directory: root, directories, guard: () => epoch.guard() },
    () => now,
  );
  const list = vi.spyOn(warmed, 'list');
  try {
    for (let i = 0; i < 2; i++) {
      const id = randomUUID();
      warmed.begin(id, 'dictation');
      warmed.seal(id, true);
    }
    expect(list).not.toHaveBeenCalled();
    expect(directories).toHaveBeenCalledOnce();
  } finally {
    warmed.closeAll();
    list.mockRestore();
  }
});

it('全设备容量仅余一段时，为在录任务预留上限，封口后按实际文件大小释放', () => {
  setRetention('forever');
  const existing = randomUUID();
  mkdirSync(path.dirname(audioPath(existing)), { recursive: true });
  writeFileSync(audioPath(existing), '');
  truncateSync(audioPath(existing), RECORDING_CAPACITY_BYTES - RECORDING_MAX_AUDIO_BYTES - 4096);
  const first = randomUUID();
  const second = randomUUID();
  store.begin(first, 'dictation');
  expect(() => store.begin(second, 'dictation')).toThrow('Recording capacity exhausted');
  expect(existsSync(audioPath(second))).toBe(false);
  store.append(first, 0, new Uint8Array(640));
  store.seal(first, true);
  store.begin(second, 'dictation');
  expect(existsSync(audioPath(second))).toBe(true);
  expect(existsSync(audioPath(existing))).toBe(true);
});

it('多段音频同时过期时，列表只执行一次清单查询和一次批量删除事务', () => {
  const ids = Array.from({ length: 6 }, () => randomUUID());
  for (const id of ids) {
    store.begin(id, 'dictation');
    store.seal(id, true);
  }
  now += RECORDING_RETENTION_MS + 1;
  const operations = vi.spyOn(DatabaseSync.prototype, 'exec');
  try {
    expect(store.listPlayable()).toEqual([]);
    expect(operations.mock.calls.filter(([sql]) => sql === 'BEGIN IMMEDIATE')).toHaveLength(2);
    for (const id of ids) expect(existsSync(audioPath(id))).toBe(false);
  } finally {
    operations.mockRestore();
  }
});

it('预热超过十分钟后开录仍不触发周期扫描，维护重查发现外部新增音频后拒绝超额开录', () => {
  const directories = vi.fn(() => [root]);
  const warmed = new RecordingStore(
    { directory: root, directories, guard: () => epoch.guard() },
    () => now,
  );
  setRetention('forever');
  try {
    warmed.reconcileCapacity();
    now += 11 * 60_000;
    const id = randomUUID();
    warmed.begin(id, 'dictation');
    expect(directories).toHaveBeenCalledOnce();
    warmed.seal(id, true);
    truncateSync(audioPath(id), RECORDING_CAPACITY_BYTES);
    warmed.reconcileCapacity();
    expect(directories).toHaveBeenCalledTimes(2);
    expect(() => warmed.begin(randomUUID(), 'dictation')).toThrow('Recording capacity exhausted');
  } finally {
    warmed.closeAll();
  }
});
