import { beforeEach, describe, expect, it, vi } from 'vitest';

const { copy, startVibration } = vi.hoisted(() => ({
  copy: vi.fn(async () => undefined),
  startVibration: vi.fn(async () => undefined),
}));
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
vi.mock('@ohos.vibrator', () => ({ default: { startVibration } }));
vi.mock('@ohos.bundle.bundleManager', () => ({ default: {} }));
vi.mock('@ohos.abilityAccessCtrl', () => ({ default: {} }));
vi.mock('@ohos.util', () => ({ default: { generateRandomUUID: () => 'local' } }));
vi.mock('../../harmony/entry/src/main/ets/pressay/ClientPolicy', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/pressay/RecordingStore', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/pressay/ContextSeal', () => ({}));
vi.mock(
  '../../harmony/entry/src/main/ets/ime/ImeRewriteClient',
  () => import('../../harmony/entry/src/main/ets/ime/CommandPolicy'),
);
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

async function prepared({ keyboardVisible = false } = {}) {
  // Load the controller with the device imports replaced, without requiring the HarmonyOS SDK in RN.
  const controllerPath = '../../harmony/entry/src/main/ets/ime/ImeController';
  const { ImeController } = await import(controllerPath);
  const auth = { ownerId: 'a', accessToken: 'first' };
  const insertText = vi.fn(async (_text: string) => false);
  const controller = Object.assign(Object.create(ImeController.prototype), {
    keyboardVisible,
    keyboardHaptics: true,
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

describe('HarmonyOS keyboard haptics', () => {
  beforeEach(() => {
    startVibration.mockClear();
  });

  it('键盘重显时同步主应用的触觉开关，连续打字不逐键读盘，隐藏或销毁后不再振动', async () => {
    const { controller } = await prepared({ keyboardVisible: true });
    let device = '{}';
    const readText = vi.fn((path: string) => (path === 'device.json' ? device : null));
    Object.assign(controller.store, { readText, deviceFile: 'device.json' });
    controller.reloadKeyboardRoster();
    controller.haptic();
    expect(startVibration).toHaveBeenCalledTimes(1);

    device = JSON.stringify({ keyboardHaptics: false });
    controller.reloadKeyboardRoster();
    readText.mockClear();
    controller.haptic();
    controller.haptic();
    expect(startVibration).toHaveBeenCalledTimes(1);
    expect(readText).not.toHaveBeenCalled();

    device = JSON.stringify({ keyboardHaptics: true });
    controller.reloadKeyboardRoster();
    readText.mockClear();
    controller.haptic();
    controller.haptic();
    expect(startVibration).toHaveBeenCalledTimes(3);
    expect(readText).not.toHaveBeenCalled();
    controller.keyboardVisible = false;
    controller.haptic();
    controller.keyboardVisible = true;
    controller.destroyed = true;
    controller.haptic();
    expect(startVibration).toHaveBeenCalledTimes(3);
  });

  it('触觉开启时主动取消口述不振动', async () => {
    const { controller, session } = await prepared({ keyboardVisible: true });
    controller.reportRunTerminal = vi.fn();
    session.formedText = () => '';
    controller.abortRun();
    expect(session.cancel).toHaveBeenCalledOnce();
    expect(startVibration).not.toHaveBeenCalled();
  });

  it('触觉开启时口述启停和成稿写入均不振动', async () => {
    const { controller, session, insertText, done } = await prepared({ keyboardVisible: true });
    Object.assign(controller, {
      voicePhase: 'listening',
      voiceKeyHintSeen: true,
      announceRunInserted: vi.fn(),
      scheduleObservation: vi.fn(),
    });
    controller.dictationUndo.recorded = vi.fn();
    session.stop = vi.fn();
    controller.voicePressOut(1, false);
    expect(session.stop).toHaveBeenCalledOnce();
    insertText.mockResolvedValueOnce(true);
    done();
    await Promise.resolve();
    clearTimeout(controller.succeededTimer);
    expect(controller.recordHistory).toHaveBeenCalledOnce();
    expect(startVibration).not.toHaveBeenCalled();
  });
});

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
  it('口述重挂后撤回数据发送同意，原会话的迟到成稿不得写入、复制或保存', async () => {
    const { controller, session, done, insertText } = await prepared();
    controller.detachedSession = session;
    controller.reattachRun();
    controller.store.hasDataSendingConsent = () => false;
    done();
    expect(insertText).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
    expect(controller.recordHistory).not.toHaveBeenCalled();
  });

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
    '读取编辑器属性时%s，丢弃学词窗口、取消挂起任务且禁止上下文读取，换回普通文本框后仍丢弃旧结果',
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
      // A secure transition must discard the previous field even if it contained a learnable edit.
      const outcome = vi.fn(() => 'upload');
      delete controller.endObservation;
      controller.observation = { outcome };
      controller.observationTimer = null;
      controller.observationTarget = { eventId: 'previous' };
      controller.secureInput = false;
      controller.onInputStart({}, client);
      expect(controller.secureInput).toBe(true);
      expect(outcome).not.toHaveBeenCalled();
      expect(controller.observation).toBeNull();
      expect(controller.observationTarget).toBeNull();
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

describe('HarmonyOS manual clipboard fallback', () => {
  async function visible() {
    copy.mockClear();
    const fixture = await prepared();
    delete fixture.controller.showNotice;
    Object.assign(fixture.controller, {
      keyboardVisible: true,
      notice: null,
      noticeTimer: null,
      versionNotice: null,
      noticeSeq: 0,
      hostGeneration: 1,
    });
    return fixture;
  }

  it('宿主同步拒绝写入时也给出复制操作', async () => {
    const { controller, done, insertText } = await visible();
    insertText.mockImplementationOnce(() => {
      throw new Error('editor gone');
    });
    done();
    await Promise.resolve();
    expect(controller.notice.action).toBe('copyResult');
    expect(copy).toHaveBeenCalledWith('private');
    controller.clearAllNotices();
  });

  it.each(['成功', '被拒绝', '抛错'])(
    '自动复制%s后仍能手动复制，通知不展示正文且重试不重复记账',
    async (outcome) => {
      const { controller, done } = await visible();
      if (outcome === '被拒绝') copy.mockRejectedValueOnce(new Error('denied'));
      if (outcome === '抛错')
        copy.mockImplementationOnce(() => {
          throw new Error('unavailable');
        });
      done();
      await Promise.resolve();
      await Promise.resolve();
      const notice = controller.notice;
      expect(notice.action).toBe('copyResult');
      expect(notice.text).toBe(outcome === '成功' ? 'copied' : 'copyFailed');
      expect(JSON.stringify(notice)).not.toContain('private');
      controller.noticeAction(notice.id);
      controller.noticeAction(notice.id);
      await Promise.resolve();
      expect(copy).toHaveBeenCalledTimes(2);
      expect(copy).toHaveBeenLastCalledWith('private');
      expect(controller.notice.text).toBe('copied');
      expect(controller.recordHistory).toHaveBeenCalledOnce();
      expect(controller.reportDelivery).toHaveBeenCalledOnce();
      controller.clearAllNotices();
    },
  );

  it.each(['换号', '同账号重登', '换输入框', '安全输入', '隐藏', '超时'])(
    '%s后旧通知不能复制成果',
    async (change) => {
      vi.useFakeTimers();
      try {
        const { controller, auth, done } = await visible();
        done();
        await Promise.resolve();
        await Promise.resolve();
        const id = controller.notice.id;
        if (change === '换号') auth.ownerId = 'b';
        if (change === '同账号重登') auth.accessToken = 'new';
        if (change === '换输入框') controller.hostGeneration++;
        if (change === '安全输入') controller.secureInput = true;
        if (change === '隐藏') controller.keyboardVisible = false;
        if (change === '超时') vi.advanceTimersByTime(6000);
        controller.noticeAction(id);
        expect(copy).toHaveBeenCalledOnce();
        expect(controller.notice).toBeNull();
      } finally {
        vi.useRealTimers();
      }
    },
  );
});

it('全文改写等待期间用户从原光标处新建选区，不能扩大到整篇文档', async () => {
  const { controller } = await prepared();
  const selectByRangeSync = vi.fn();
  Object.assign(controller, {
    selectionBegin: 0,
    selectionEnd: 3,
    client: { selectByRangeSync, getForwardSync: () => '', getBackwardSync: () => '全部内容' },
  });
  expect(controller.selectRewriteRange('all', '全部内容', 'replace')).toBeNull();
  expect(selectByRangeSync).not.toHaveBeenCalled();
  controller.selectionEnd = 0;
  expect(controller.selectRewriteRange('all', '全部内容', 'replace')?.text).toBe('全部内容');
  expect(selectByRangeSync).toHaveBeenCalledWith({ start: 0, end: 4 });
});
