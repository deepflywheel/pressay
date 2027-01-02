vi.mock('libpressay_codec.so', () => import('@pressay/word-count'));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { listeners } = vi.hoisted(() => ({
  listeners: new Map<number, (event: { data: Record<string, unknown> }) => void>(),
}));
vi.mock('@rnoh/react-native-openharmony/ts', () => ({
  TurboModule: class {
    constructor(readonly ctx: unknown) {}
  },
}));
vi.mock('@ohos.events.emitter', () => ({
  default: {
    on: ({ eventId }: { eventId: number }, listener: () => void) =>
      listeners.set(eventId, listener),
  },
}));
vi.mock('@ohos.commonEventManager', () => ({
  default: { createSubscriber: async () => ({}), subscribe: vi.fn() },
}));
vi.mock('@ohos.abilityAccessCtrl', () => ({}));
vi.mock('@ohos.multimedia.audio', () => ({}));
vi.mock('@ohos.bundle.bundleManager', () => ({}));
vi.mock('@ohos.security.cryptoFramework', () => ({}));
vi.mock('@ohos.i18n', () => ({}));
vi.mock('@ohos.inputMethod', () => ({}));
vi.mock('@ohos.pasteboard', () => ({}));
const photo = vi.hoisted(() => ({
  showAssetsCreationDialog: vi.fn(),
  release: vi.fn(),
  unlinkSync: vi.fn(),
  writeSync: vi.fn(),
}));
vi.mock('@ohos.util', () => ({
  default: {
    Base64Helper: class {
      decodeSync(value: string) {
        return Uint8Array.from(Buffer.from(value, 'base64'));
      }
    },
  },
}));
vi.mock('@kit.CoreFileKit', () => ({
  fileUri: { getUriFromPath: (path: string) => 'file://' + path },
  fileIo: {
    OpenMode: { CREATE: 1, WRITE_ONLY: 2, TRUNC: 4 },
    openSync: (path: string) => ({ fd: path }),
    closeSync: vi.fn(),
    writeSync: photo.writeSync,
    unlinkSync: photo.unlinkSync,
  },
}));
vi.mock('@kit.MediaLibraryKit', () => ({
  photoAccessHelper: { getPhotoAccessHelper: () => photo, PhotoType: { IMAGE: 1 } },
}));
vi.mock('@kit.RemoteCommunicationKit', () => ({}));
vi.mock('@kit.ShareKit', () => ({}));
vi.mock('@kit.ArkData', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/pressay/PressayStore', () => ({
  PressayStore: { open: async () => ({}) },
}));
vi.mock('../../harmony/entry/src/main/ets/pressay/ContextSeal', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/pressay/PressayRecordingStoreModule', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/pressay/RecordingStore', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/pressay/ClientPolicy', () => ({}));

async function browser() {
  const modulePath = '../../harmony/entry/src/main/ets/pressay/PressayMobileRuntimeModule';
  const { PressayMobileRuntimeModule, APP_FOREGROUND_EVENT_ID, BROWSER_CALLBACK_EVENT_ID } =
    await import(modulePath);
  const openLink = vi.fn(async () => undefined);
  const runtime = new PressayMobileRuntimeModule({
    uiAbilityContext: { cacheDir: '/cache', openLink, abilityInfo: { bundleName: 'test' } },
    rnInstance: { emitDeviceEvent: vi.fn() },
  });
  return {
    save: () => runtime.saveCommunityCode('iVBORw=='),
    openLink,
    start: (flow: string): Promise<string | null> =>
      runtime.openBrowserSignIn(
        `https://pressay.ai/en/desktop-login/#flow=${flow}&challenge=test&method=google`,
        'pressay',
      ),
    callback: (uri: string) => listeners.get(BROWSER_CALLBACK_EVENT_ID)!({ data: { uri } }),
    foreground: (foreground: boolean) =>
      listeners.get(APP_FOREGROUND_EVENT_ID)!({ data: { foreground } }),
  };
}

const previous = 'p'.repeat(43);
const current = 'c'.repeat(43);
const callbackUrl = (flow: string) =>
  `pressay://auth/browser#flow=${flow}&ticket=${'t'.repeat(43)}`;

describe('鸿蒙系统浏览器登录回跳', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    listeners.clear();
    vi.useRealTimers();
  });

  it('后一轮替代旧轮后，旧轮打开浏览器迟到失败不清除新轮，重复回跳只交给应用一次', async () => {
    const app = await browser();
    let fail!: (error: Error) => void;
    app.openLink.mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const old = app.start(previous);
    const done = vi.fn();
    void app.start(current).then(done);
    await expect(old).resolves.toBeNull();
    fail(new Error('could not open'));
    await vi.advanceTimersByTimeAsync(0);
    app.callback(callbackUrl(current));
    app.callback(callbackUrl(current));
    await vi.advanceTimersByTimeAsync(0);
    expect(done.mock.calls).toEqual([[callbackUrl(current)]]);
  });

  it.each(['先回前台', '先收到回跳'])(
    '新授权过程中%s时，上一轮回跳和其他深链不消耗本轮回调或触发关闭',
    async (order) => {
      const app = await browser();
      const done = vi.fn();
      void app.start(current).then(done);
      app.foreground(false);
      if (order === '先回前台') app.foreground(true);
      app.callback(callbackUrl(previous));
      app.callback('pressay://settings/keyboards');
      if (order === '先收到回跳') app.foreground(true);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(done).not.toHaveBeenCalled();
      app.callback(callbackUrl(current));
      await vi.advanceTimersByTimeAsync(0);
      expect(done.mock.calls).toEqual([[callbackUrl(current)]]);
    },
  );

  it('当前打开浏览器失败时交给界面处理，再次登录关闭浏览器不回跳时按取消结束', async () => {
    const app = await browser();
    app.openLink.mockRejectedValueOnce(new Error('could not open'));
    await expect(app.start(previous)).rejects.toThrow('could not open');
    const result = app.start(current);
    app.foreground(false);
    app.foreground(true);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(result).resolves.toBeNull();
  });

  it('上一轮回跳被忽略后再回浏览器并关闭，本轮仍按取消结束', async () => {
    const app = await browser();
    const result = app.start(current);
    app.foreground(false);
    app.callback(callbackUrl(previous));
    app.foreground(true);
    app.foreground(false);
    app.foreground(true);
    await vi.advanceTimersByTimeAsync(1_000);
    await expect(result).resolves.toBeNull();
  });

  it.each(['pressay://auth/browser', 'pressay://auth/browser?unexpected=true'])(
    '官网返回 %s 时原样交给共用登录服务判定取消或错误',
    async (uri) => {
      const app = await browser();
      const result = app.start(current);
      app.callback(uri);
      await expect(result).resolves.toBe(uri);
    },
  );
});

it('writes the PNG only to an approved photo URI and cleans up on cancellation', async () => {
  const app = await browser();
  photo.showAssetsCreationDialog
    .mockResolvedValueOnce([])
    .mockResolvedValueOnce(['photo://approved']);
  await expect(app.save()).rejects.toThrow('cancelled');
  expect(photo.writeSync).toHaveBeenCalledTimes(1);
  await app.save();
  expect(photo.writeSync).toHaveBeenLastCalledWith(
    'photo://approved',
    new Uint8Array([137, 80, 78, 71]).buffer,
  );
  expect(photo.release).toHaveBeenCalledTimes(2);
  expect(photo.unlinkSync).toHaveBeenCalledTimes(2);
  listeners.clear();
});
