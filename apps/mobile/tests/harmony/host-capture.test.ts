import { beforeEach, afterEach, expect, it, vi } from 'vitest';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
// Like the other native harnesses, load ArkTS at runtime. Hvigor provides platform types.
const rootPath = '../../harmony/entry/src/main/ets';
const { HostCaptureLink } = await import(rootPath + '/ime/HostCaptureLink');
const { KeyboardCaptureHost } = await import(rootPath + '/pressay/KeyboardCaptureHost');

const mock = vi.hoisted(() => {
  const files = new Map<string, string>();
  const frames: (ArrayBuffer | null)[] = [];
  const handlers = new Map<string, (value: unknown) => void>();
  const mic = {
    on: (name: string, handler: (value: unknown) => void) => handlers.set(name, handler),
    start: vi.fn(async () => undefined),
    stop: vi.fn(async () => undefined),
    release: vi.fn(async () => undefined),
  };
  return {
    handlers,
    mic,
    files,
    frames,
    start: vi.fn(async () => undefined),
    end: vi.fn(async () => undefined),
    open: vi.fn((_id: string, reader: boolean) => (reader ? 1 : 2)),
    close: vi.fn(),
    write: vi.fn((path: string, data: string) => files.set(path, data)),
  };
});
vi.mock('libpressay_codec.so', () => ({
  streamOpen: mock.open,
  streamClose: mock.close,
  streamPush: (_id: number, bytes: ArrayBuffer) => {
    mock.frames.push(bytes);
    return 0;
  },
  streamPull: () => (mock.frames.length ? mock.frames.shift() : new ArrayBuffer(0)),
}));
vi.mock('@ohos.hilog', () => ({ default: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));
vi.mock('@ohos.file.fs', () => ({
  default: {
    OpenMode: {},
    accessSync: (name: string) => mock.files.has(name),
    mkdirSync: vi.fn(),
    openSync: (name: string) => ({ fd: name }),
    writeSync: mock.write,
    closeSync: vi.fn(),
    readTextSync: (name: string) => mock.files.get(name),
    unlinkSync: (name: string) => mock.files.delete(name),
    renameSync: (from: string, to: string) => {
      mock.files.set(to, mock.files.get(from)!);
      mock.files.delete(from);
    },
    listFileSync: (directory: string) =>
      [...mock.files.keys()].map((name) => name.slice(directory.length + 1)),
    statSync: () => ({ mtime: Date.now() / 1000 }),
  },
}));
vi.mock('@ohos.resourceschedule.backgroundTaskManager', () => ({
  default: {
    BackgroundMode: {},
    startBackgroundRunning: mock.start,
    stopBackgroundRunning: mock.end,
  },
}));
vi.mock('@ohos.app.ability.wantAgent', () => ({
  default: { getWantAgent: vi.fn(), OperationType: {}, WantAgentFlags: {} },
}));
vi.mock('@ohos.multimedia.audio', () => ({
  default: {
    AudioSamplingRate: {},
    AudioChannel: {},
    AudioSampleFormat: {},
    AudioEncodingType: {},
    SourceType: {},
    InterruptForceType: { INTERRUPT_FORCE: 1 },
    InterruptHint: { INTERRUPT_HINT_RESUME: 2 },
    createAudioCapturer: async () => mock.mic,
  },
}));
vi.mock('../../harmony/entry/src/main/ets/pressay/PressayStore', () => ({
  PressayStore: { open: async () => ({ root: 'group' }) },
}));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mock.files.clear();
  mock.frames.length = 0;
  mock.handlers.clear();
});
afterEach(() => vi.useRealTimers());
const tick = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const emit = (...values: number[]) => mock.handlers.get('readData')!(new Uint8Array(values).buffer);
const id = 'abcd1234';
function request(host: InstanceType<typeof KeyboardCaptureHost>, runId = id, skip = 0) {
  const startAbility = vi.fn(() => host.start({ abilityInfo: {} } as never, runId));
  const samples: number[] = [];
  const lost = vi.fn(),
    unavailable = vi.fn();
  const link = new HostCaptureLink({ applicationInfo: {}, startAbility } as never, 'group', runId, {
    onLive: () => link.begin(skip),
    onPcm: (bytes: Uint8Array) => samples.push(...bytes),
    onUnavailable: unavailable,
    onLost: lost,
  });
  link.request();
  return { link, startAbility, samples, lost, unavailable };
}

it('交接先收到音频再停本地采音，去重、长时后台、停录尾帧和待命释放同时成立', async () => {
  const host = new KeyboardCaptureHost();
  const legacy = 'group/keyboard-capture/1234abcd.pcm';
  mock.files.set(legacy, 'legacy');
  const first = request(host, id, 4);
  await tick(100);
  expect(mock.files.has(legacy)).toBe(false);
  expect(first.link.active).toBe(false);
  emit(1, 2);
  await tick(100);
  emit(3, 4, 5, 6);
  await tick(30_000);
  expect(first.link.active).toBe(true);
  expect(mock.end).not.toHaveBeenCalled();
  emit(7, 8);
  const done = first.link.finish();
  await tick(200);
  await done;
  expect(first.samples).toEqual([5, 6, 7, 8]);
  expect(mock.mic.stop).toHaveBeenCalledTimes(1);
  expect(mock.mic.release).toHaveBeenCalledTimes(1);
  expect(mock.end).toHaveBeenCalledTimes(1);
  expect(mock.close).toHaveBeenCalledTimes(2);
  await tick(5000);
  expect(mock.mic.start).toHaveBeenCalledTimes(1);
  const second = request(host, 'abcd5678');
  await tick(110);
  emit(9, 10);
  await tick(300);
  expect(second.startAbility).not.toHaveBeenCalled();
  expect(second.samples).toEqual([9, 10]);
  second.link.close();
  await tick(200);
  expect(mock.mic.release).toHaveBeenCalledTimes(2);
  expect(mock.end).toHaveBeenCalledTimes(2);
  for (const [name, contents] of mock.write.mock.calls) {
    expect(name).toMatch(/\.json\.tmp$/);
    expect(
      Object.keys(JSON.parse(contents)).every((key) =>
        ['state', 'at', 'runId', 'firstSampleAt', 'bytes', 'reason'].includes(key),
      ),
    ).toBe(true);
  }
});

it('后台请求被拒后由前台重试，系统强制中断只释放一次', async () => {
  const host = new KeyboardCaptureHost();
  const first = request(host);
  await tick(50);
  first.link.close();
  await tick(200);
  mock.start.mockRejectedValueOnce(new Error('background'));
  const second = request(host, 'abcd5678');
  await tick(400);
  expect(second.startAbility).toHaveBeenCalledOnce();
  emit(1, 2);
  await tick(150);
  expect(second.link.active).toBe(true);
  mock.handlers.get('audioInterrupt')!({ forceType: 1, hintType: 1 });
  await tick(200);
  expect(second.lost).toHaveBeenCalledOnce();
  expect(mock.mic.release).toHaveBeenCalledTimes(2);
  expect(mock.mic.start).toHaveBeenCalledTimes(2);
});

it('取消后迟到的主应用请求不能重新开麦', async () => {
  const host = new KeyboardCaptureHost();
  const first = request(host);
  first.link.close();
  await tick(500);
  expect(mock.mic.start).not.toHaveBeenCalled();
  expect(mock.start).not.toHaveBeenCalled();
});

it('主应用开麦失败时清理录音器和持续任务，键盘保留本地采音', async () => {
  mock.mic.start.mockRejectedValueOnce(new Error('audio'));
  const first = request(new KeyboardCaptureHost());
  await tick(200);
  expect(mock.mic.release).toHaveBeenCalledOnce();
  expect(mock.end).toHaveBeenCalledOnce();
  expect(first.unavailable).toHaveBeenCalledOnce();
  expect(first.link.active).toBe(false);
});

it('接收端中断后失去通道只结束一次，迟到音频不能进入下一轮', async () => {
  const host = new KeyboardCaptureHost();
  const first = request(host);
  await tick(10);
  emit(1, 2);
  await tick(120);
  const previous = mock.handlers.get('readData')!;
  mock.frames.push(null);
  await tick(300);
  expect(first.lost).toHaveBeenCalledOnce();
  expect(mock.mic.release).toHaveBeenCalledOnce();
  const next = request(host, 'abcd5678');
  await tick(120);
  previous(new Uint8Array([3, 4]).buffer);
  emit(5, 6);
  await tick(100);
  expect(next.samples).toEqual([5, 6]);
  next.link.close();
  await tick(200);
});

it('启动时主应用被挂起也能在原交接时限内发起唤醒', async () => {
  mock.files.set('group/keyboard-capture/standby.json', JSON.stringify({ at: Date.now() }));
  const run = request(new KeyboardCaptureHost());
  expect(run.startAbility).not.toHaveBeenCalled();
  await tick(400);
  expect(run.startAbility).toHaveBeenCalledOnce();
  emit(1, 2);
  await tick(150);
  expect(run.link.active).toBe(true);
  run.link.close();
  await tick(200);
});

it.runIf(process.platform === 'darwin' || process.platform === 'linux')(
  '双进程传输阻塞后按样本恢复，不丢尾帧',
  () => {
    const dir = mkdtempSync(join(tmpdir(), 'pressay-stream-'));
    const bin = join(dir, 'stream');
    try {
      execFileSync(
        'c++',
        [
          '-std=c++17',
          '-Wall',
          '-Wextra',
          '-Werror',
          join(import.meta.dirname, 'capture-stream.cpp'),
          '-o',
          bin,
        ],
        { timeout: 20000 },
      );
      execFileSync(bin, [], { timeout: 5000 });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  },
  30000,
);
