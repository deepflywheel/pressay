import { beforeEach, expect, it, vi } from 'vitest';
import { TranslationSetup } from '../../src/main/voice/translation-setup.js';
const mocks = vi.hoisted(() => ({
  valid: true,
  signedIn: true,
  focus: vi.fn<() => Promise<Record<string, unknown>>>(),
  update: vi.fn(),
  open: vi.fn(),
  close: vi.fn(),
  hide: vi.fn(),
  show: vi.fn(),
  start: vi.fn(),
}));
vi.mock('../../src/main/account/auth-store.js', () => ({
  authStore: {
    get isSignedIn() {
      return mocks.signedIn;
    },
  },
}));
vi.mock('../../src/main/storage/local-data.js', () => ({
  ownerEpoch: { guard: () => ({ ownerId: 'owner', valid: () => mocks.valid }) },
}));
vi.mock('../../src/main/system/native-helper.js', () => ({
  nativeHelper: { focusContext: mocks.focus },
}));
vi.mock('../../src/main/voice/translation-preferences.js', () => ({
  saveTranslationPreferences: mocks.update,
}));
vi.mock('../../src/main/windows/window-manager.js', () => ({
  windowManager: {
    openTranslationSetup: mocks.open,
    close: mocks.close,
    hideTranslationSetup: mocks.hide,
    showTranslationSetup: mocks.show,
  },
}));
const target = {
  focusTargetId: 'editor-field',
  appBundleId: 'test.editor',
  appPid: 987654,
  editable: true,
  secure: false,
};
let setup: TranslationSetup;
beforeEach(() => {
  vi.resetAllMocks();
  mocks.valid = true;
  mocks.signedIn = true;
  mocks.focus.mockResolvedValue(target);
  setup = new TranslationSetup(mocks.start);
});
async function open(): Promise<string> {
  await setup.open();
  return setup.snapshot()!.requestId;
}
it('[pressay-rf-2026-11-03-2] 先选择语言，保存并回到原输入位置后直接启动一次翻译', async () => {
  const id = await open();

  expect(mocks.start).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
  expect(await setup.select(id, 'ja')).toEqual({ ok: true });
  expect(mocks.update).toHaveBeenCalledExactlyOnceWith('ja', true);
  expect(mocks.hide).toHaveBeenCalledOnce();
  expect(mocks.close).toHaveBeenCalledWith('translation');
  expect(mocks.start).toHaveBeenCalledOnce();
  expect(setup.active).toBe(false);
  expect(mocks.hide.mock.invocationCallOrder[0]).toBeLessThan(
    mocks.focus.mock.invocationCallOrder[1]!,
  );
});
it.each(['auto', 'not-a-language', null])('非法语言 %s 不保存、不启动', async (language) => {
  expect(await setup.select(await open(), language)).toMatchObject({ ok: false });
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
});
it('取消后迟到选择不保存、不启动', async () => {
  const id = await open();
  setup.cancel(id);

  expect(await setup.select(id, 'en')).toEqual({ ok: false, reason: 'expired' });
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
});
it('保存失败保留浮层并允许重试', async () => {
  const id = await open();
  mocks.update.mockImplementationOnce(() => {
    throw Error('disk');
  });

  expect(await setup.select(id, 'en')).toEqual({ ok: false, reason: 'save_failed' });
  expect(mocks.hide).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
  expect(await setup.select(id, 'en')).toEqual({ ok: true });
});
it.each([
  { ...target, focusTargetId: 'other-field' },
  { ...target, secure: true },
  { ...target, appBundleId: 'ai.pressay.desktop' },
])('焦点变化或不安全时不启动', async (focus) => {
  const id = await open();
  mocks.focus.mockResolvedValueOnce(focus);

  expect(await setup.select(id, 'en')).toEqual({ ok: false, reason: 'focus_changed' });
  expect(mocks.show).toHaveBeenCalledOnce();
  expect(mocks.start).not.toHaveBeenCalled();
});
it('请求准备期间取消，迟到焦点不重新开窗', async () => {
  let resolve!: (focus: typeof target) => void;
  mocks.focus.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const work = setup.open();
  setup.cancel();
  resolve(target);
  await work;

  expect(mocks.open).not.toHaveBeenCalled();
});
it('焦点检查期间退出或取消，重复提交与迟到回执均不启动', async () => {
  const id = await open();
  let resolve!: (focus: typeof target) => void;
  mocks.focus.mockReturnValueOnce(
    new Promise((done) => {
      resolve = done;
    }),
  );
  const work = setup.select(id, 'en');

  expect(await setup.select(id, 'en')).toEqual({ ok: false, reason: 'expired' });
  mocks.valid = false;
  resolve(target);

  expect(await work).toEqual({ ok: false, reason: 'expired' });
  expect(mocks.start).not.toHaveBeenCalled();
  expect(setup.active).toBe(false);
});
it('旧请求不能取消新窗口或选择新窗口语言', async () => {
  const old = await open();
  setup.cancel();
  const current = await open();
  setup.cancel(old);

  expect(setup.snapshot()?.requestId).toBe(current);
  expect(await setup.select(old, 'en')).toEqual({ ok: false, reason: 'expired' });
  expect(mocks.update).not.toHaveBeenCalled();
});

it('选择前账户代次已变化时不写入目标语言', async () => {
  const id = await open();
  mocks.valid = false;

  expect(await setup.select(id, 'en')).toEqual({ ok: false, reason: 'expired' });
  expect(mocks.update).not.toHaveBeenCalled();
  expect(mocks.start).not.toHaveBeenCalled();
});

it('原输入位置无法读取时仍可选语言，但不冒险自动录音', async () => {
  mocks.focus.mockRejectedValueOnce(new Error('helper unavailable'));
  const id = await open();

  expect(mocks.open).toHaveBeenCalledOnce();
  expect(await setup.select(id, 'en')).toEqual({ ok: false, reason: 'focus_changed' });
  expect(mocks.start).not.toHaveBeenCalled();
});
