import { beforeEach, describe, expect, it, vi } from 'vitest';

const { copy } = vi.hoisted(() => ({ copy: vi.fn(async () => undefined) }));
vi.mock('@ohos.app.ability.ConfigurationConstant', () => ({ default: {} }));
vi.mock('@ohos.commonEventManager', () => ({ default: {} }));
vi.mock('@ohos.display', () => ({ default: {} }));
vi.mock('@ohos.hilog', () => ({ default: { info: vi.fn() } }));
vi.mock('@ohos.i18n', () => ({ default: { System: { getSystemLocale: () => 'en-US' } } }));
vi.mock('@ohos.inputMethodEngine', () => ({ default: { PATTERN_TEXT: 1, PATTERN_PASSWORD: 2 } }));
vi.mock('@ohos.pasteboard', () => ({
  default: {
    createData: (_: string, text: string) => text,
    getSystemPasteboard: () => ({ setData: copy }),
  },
}));
vi.mock('@ohos.vibrator', () => ({ default: {} }));
vi.mock('@ohos.bundle.bundleManager', () => ({ default: {} }));
vi.mock('@ohos.abilityAccessCtrl', () => ({ default: {} }));
vi.mock('@ohos.util', () => ({ default: { generateRandomUUID: () => 'local' } }));
vi.mock('../../harmony/entry/src/main/ets/pressay/ClientPolicy', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/pressay/RecordingStore', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/pressay/ContextSeal', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/ime/ImeRewriteClient', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/ime/ImeRunEvents', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/ime/ImeQuota', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/ime/KeyboardBridge', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/ime/ImeVoiceSession', () => ({
  ImeVoiceSession: class {
    running = true;
    isConfirmed = true;
    cancel = vi.fn();
    asrDiagnostics = () => ({});
    constructor(
      _store: unknown,
      _header: unknown,
      _locale: unknown,
      readonly callbacks: unknown,
    ) {}
  },
}));

async function prepared() {
  // Load the controller with the device imports replaced, without requiring the HarmonyOS SDK in RN.
  const controllerPath = '../../harmony/entry/src/main/ets/ime/ImeController';
  const { ImeController } = await import(controllerPath);
  const auth = { ownerId: 'a', accessToken: 'first' };
  const insertText = vi.fn(async (_text: string) => false);
  const controller = Object.assign(Object.create(ImeController.prototype), {
    client: { insertText },
    store: { authSnapshot: () => ({ ...auth }), hasDataSendingConsent: () => true },
    dictationUndo: { clear: vi.fn() },
    policy: { blocked: () => false },
    microphoneGranted: () => true,
    captureContext: () => null,
    endObservation: vi.fn(),
    publishModel: vi.fn(),
    scheduleQuotaNotice: vi.fn(),
    recordHistory: vi.fn(),
    recordDictionaryUsage: vi.fn(),
    reportDelivery: vi.fn(),
    showNotice: vi.fn(),
    tr: (id: string) => id,
    detachedStopTimer: null,
  });
  controller.prepareRun(false);
  controller.pendingCapture = null;
  const { session } = controller;
  return {
    controller,
    auth,
    insertText,
    session,
    done: () => session.callbacks.onDone({ text: 'private', quality: 'raw_recovery' }),
  };
}

describe('HarmonyOS keyboard delivery', () => {
  beforeEach(() => {
    copy.mockClear();
  });
  it.each([
    ['登出', '', ''],
    ['换号', 'b', 'second'],
    ['同账号重登', 'a', 'second'],
  ])(
    '口述挂起后%s，键盘重挂时取消旧任务，迟到的原文不得写入或复制',
    async (_, ownerId, accessToken) => {
      const { controller, auth, insertText, session, done } = await prepared();
      controller.detachedSession = session;
      Object.assign(auth, { ownerId, accessToken });
      controller.reattachRun();
      done();
      expect(session.cancel).toHaveBeenCalledOnce();
      expect(insertText).not.toHaveBeenCalled();
      expect(copy).not.toHaveBeenCalled();
      expect(controller.recordHistory).not.toHaveBeenCalled();
    },
  );
  it('口述重挂后换号，断线返回的原文不得写入或复制', async () => {
    const { controller, auth, insertText, session, done } = await prepared();
    controller.detachedSession = session;
    controller.reattachRun();
    auth.ownerId = 'b';
    done();
    expect(insertText).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
  });
  it('宿主返回写入失败前同账号重登，不再复制旧会话的口述', async () => {
    const { auth, insertText, done } = await prepared();
    done();
    auth.accessToken = 'second';
    await Promise.resolve();
    expect(insertText).toHaveBeenCalledWith('private');
    expect(copy).not.toHaveBeenCalled();
  });
  it('未换号重挂后宿主拒绝插入时仍复制原文', async () => {
    const { controller, session, insertText, done } = await prepared();
    controller.detachedSession = session;
    controller.reattachRun();
    done();
    await Promise.resolve();
    expect(insertText).toHaveBeenCalledWith('private');
    expect(copy).toHaveBeenCalledWith('private');
  });
});

describe('HarmonyOS editor attributes', () => {
  it.each([
    [
      '抛错',
      () => {
        throw new Error('unavailable');
      },
    ],
    ['缺失输入类型', () => ({})],
    ['密码框', () => ({ inputPattern: 2 })],
  ] as const)(
    '读取编辑器属性时%s，取消挂起任务且禁止上下文读取，换回普通文本框后仍丢弃旧结果',
    async (_, getEditorAttributeSync) => {
      copy.mockClear();
      const { controller, session, done, insertText } = await prepared();
      const read = vi.fn();
      const client = {
        getEditorAttributeSync,
        insertText,
        getForwardSync: read,
        getBackwardSync: read,
      };
      Object.assign(controller, {
        detachedSession: session,
        clearAllNotices: vi.fn(),
        compactHistoryOnce: vi.fn(),
        reloadKeyboardRoster: vi.fn(),
        refreshCoach: vi.fn(),
        reflectVersionPolicy: vi.fn(),
        runActive: () => false,
      });
      controller.onInputStart({}, client);
      expect(controller.secureInput).toBe(true);
      expect(session.cancel).toHaveBeenCalledOnce();
      expect(controller.detachedSession).toBeNull();
      session.running = false;
      controller.prepareRun(false);
      controller.undoDictation();
      controller.redoDictation();
      controller.readFieldSnapshot();
      controller.readWritingContext();
      expect(read).not.toHaveBeenCalled();
      expect(controller.run).toBeNull();
      controller.warmForKeyboard = vi.fn();
      controller.onInputStart(
        {},
        { ...client, getEditorAttributeSync: () => ({ inputPattern: 1 }) },
      );
      expect(controller.secureInput).toBe(false);
      done();
      expect(insertText).not.toHaveBeenCalled();
      expect(copy).not.toHaveBeenCalled();
    },
  );
});
