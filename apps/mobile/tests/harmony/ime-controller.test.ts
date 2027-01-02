import { CLIENT_DOWNLOAD_URLS } from '@pressay/contracts';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { copy, startVibration, device, appInfo } = vi.hoisted(() => ({
  device: { productModel: 'phone' },
  appInfo: { debug: false },
  copy: vi.fn(async () => undefined),
  startVibration: vi.fn(async () => undefined),
}));
vi.mock('@ohos.app.ability.ConfigurationConstant', () => ({ default: {} }));
vi.mock('@ohos.commonEventManager', () => ({ default: {} }));
vi.mock('@ohos.deviceInfo', () => ({ default: device }));
vi.mock('@ohos.display', () => ({ default: {} }));
vi.mock('@ohos.hilog', () => ({ default: { info: vi.fn() } }));
vi.mock('@ohos.i18n', () => ({ default: { System: { getSystemLocale: () => 'en-US' } } }));
vi.mock('@ohos.inputMethodEngine', () => ({
  default: { PATTERN_TEXT: 1, PATTERN_PASSWORD: 2, SecurityMode: { FULL: 1, BASIC: 0 } },
}));
vi.mock('@ohos.pasteboard', () => ({
  default: {
    createData: (_: string, text: string) => text,
    getSystemPasteboard: () => ({ setData: copy }),
  },
}));
vi.mock('@ohos.vibrator', () => ({ default: { startVibration } }));
vi.mock('@ohos.bundle.bundleManager', () => ({
  default: { BundleFlag: {}, getBundleInfoForSelfSync: () => ({ versionName: '1.0.0', appInfo }) },
}));
vi.mock('@ohos.net.http', () => ({ default: {} }));
vi.mock('@ohos.abilityAccessCtrl', () => ({ default: {} }));
vi.mock('@ohos.util', () => ({ default: { generateRandomUUID: () => 'local' } }));
vi.mock('../../harmony/entry/src/main/ets/pressay/RecordingStore', () => ({}));
vi.mock('../../harmony/entry/src/main/ets/pressay/ContextSeal', () => ({}));
vi.mock(
  '../../harmony/entry/src/main/ets/ime/ImeRewriteClient',
  () => import('../../harmony/entry/src/main/ets/ime/CommandPolicy'),
);
vi.mock('../../harmony/entry/src/main/ets/ime/ImeRunEvents', () => ({ sendClientEvent: vi.fn() }));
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
    fullExperience: true,
    ability: { getSecurityMode: () => 1 },
    context: { applicationInfo: { name: 'pressay' } },
    hostBundle: 'external',
    hostGeneration: 1,
    queuedNotices: [],
    client: { insertText },
    store: {
      authSnapshot: () => ({ ...auth }),
      hasDataSendingConsent: () => true,
      deviceFile: 'device.json',
      readText: vi.fn(() => '{}'),
    },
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
  controller.reloadKeyboardRoster();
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

it('shows switch guidance only with full access and remembers completion in the keyboard sandbox', async () => {
  const { controller } = await prepared({ keyboardVisible: true });
  const writeAtomic = vi.fn(() => true);
  Object.assign(controller, {
    context: { filesDir: '/local', applicationInfo: { name: 'pressay' } },
    store: { readText: () => null, writeAtomic },
  });
  controller.typingKeyboards = [];
  controller.enabledKeyboardIds = ['voice'];
  controller.applyKeyboardAccess(false);
  expect(controller.tutorialEligible).toBe(false);
  expect(controller.activeVoicePaneId()).toBeNull();
  controller.applyKeyboardAccess(true);
  expect(controller.tutorialEligible).toBe(true);
  controller.markSwitchTutorialSeen();
  expect(writeAtomic).toHaveBeenCalledWith('/local/keyboard-switch-tutorial-seen', '1');
  expect(controller.tutorialEligible).toBe(false);
  controller.store.readText = () => '1';
  controller.applyKeyboardAccess(true);
  expect(controller.tutorialEligible).toBe(false);
});

it.each([
  ['version-required', true],
  ['version-recommended', false],
] as const)('鸿蒙输入法的 %s 提示提供独立分组的更新入口', async (kind, blocked) => {
  const { controller } = await prepared();
  const startAbility = vi.fn(async () => undefined);
  Object.assign(controller, {
    keyboardVisible: true,
    context: { startAbility },
    policy: { blocked: () => blocked, recommended: () => !blocked },
    runActive: () => false,
  });

  controller.reflectVersionPolicy();
  const [, , notice, action] = controller.showNotice.mock.calls.at(-1)!;
  expect(notice).toBe(kind);
  expect(action.label).toBe('updateAction');
  action.perform();
  expect(startAbility).toHaveBeenCalledExactlyOnceWith({
    action: 'ohos.want.action.viewData',
    entities: ['entity.system.browsable'],
    uri: CLIENT_DOWNLOAD_URLS['pressay-harmony'],
  });
});

it('确认前切回基础模式时不得开始采集', async () => {
  const { controller, session } = await prepared({ keyboardVisible: true });
  controller.fullExperience = false;
  Object.assign(session, { isConfirmed: false, confirm: vi.fn() });
  Object.assign(controller, { canDeliver: () => true, discardPrepared: vi.fn() });
  controller.confirmRun('dictation');
  expect(session.confirm).not.toHaveBeenCalled();
  expect(controller.discardPrepared).toHaveBeenCalledOnce();
});

it.each([
  ['phone', true, 1],
  ['phone', false, 1],
  ['emulator', false, 1],
  ['emulator', true, 0],
] as const)('鸿蒙录音交接 %s debug=%s，仅调试模拟器保留前台录音', async (model, debug, calls) => {
  const { controller, session, auth } = await prepared({ keyboardVisible: true });
  device.productModel = model;
  appInfo.debug = debug;
  try {
    Object.assign(session, { isConfirmed: false, confirm: vi.fn(), useHostCapture: vi.fn() });
    Object.assign(controller, {
      canDeliver: () => true,
      clearNotice: vi.fn(),
      clearFrozenMaterial: vi.fn(),
      checkVersionPolicy: vi.fn(),
      warmAccount: {
        token: auth.accessToken,
        owner: auth.ownerId,
        until: Infinity,
        result: Promise.resolve(null),
      },
    });
    controller.confirmRun('dictation');
    await Promise.resolve();
    expect(session.confirm).toHaveBeenCalledOnce();
    expect(session.useHostCapture).toHaveBeenCalledTimes(calls);
  } finally {
    device.productModel = 'phone';
    appInfo.debug = false;
  }
});

describe('鸿蒙键盘打字触觉', () => {
  beforeEach(() => {
    startVibration.mockClear();
  });

  it('旧设置默认开启，每次键盘重载后按最新开关仅震动一次', async () => {
    const { controller } = await prepared({ keyboardVisible: true });
    controller.haptic();
    expect(startVibration).toHaveBeenCalledOnce();
    expect(startVibration).toHaveBeenCalledWith(
      { type: 'time', duration: 8 },
      { id: 0, usage: 'touch' },
    );

    const setHaptics = (keyboardHaptics: boolean) => {
      controller.store.readText.mockImplementation((path: string) =>
        path === 'device.json' ? JSON.stringify({ keyboardHaptics }) : '{}',
      );
      controller.reloadKeyboardRoster();
    };
    setHaptics(false);
    controller.haptic();
    expect(startVibration).toHaveBeenCalledOnce();
    setHaptics(true);
    controller.store.readText.mockClear();
    controller.haptic();
    controller.haptic();
    expect(startVibration).toHaveBeenCalledTimes(3);
    expect(controller.store.readText).not.toHaveBeenCalled();
  });

  it('键盘隐藏或销毁后忽略迟到的按键振动请求', async () => {
    const { controller } = await prepared();
    controller.haptic();
    controller.keyboardVisible = true;
    controller.destroyed = true;
    controller.haptic();
    expect(startVibration).not.toHaveBeenCalled();
  });

  it('设备不支持或拒绝震动时不重试也不阻断后续输入', async () => {
    const { controller, insertText } = await prepared({ keyboardVisible: true });
    startVibration.mockImplementationOnce(() => {
      throw new Error('unsupported');
    });
    startVibration.mockRejectedValueOnce(new Error('denied'));
    controller.haptic();
    controller.haptic();
    controller.insertText('a');
    expect(insertText).toHaveBeenCalledWith('a');
    expect(startVibration).toHaveBeenCalledTimes(2);
  });

  it('发起并取消口述不触发打字震动', async () => {
    const { controller, session } = await prepared({ keyboardVisible: true });
    session.formedText = () => null;
    controller.takeRunEventTarget = () => null;
    controller.reportRunTerminal = vi.fn();
    controller.abortRun();
    expect(session.cancel).toHaveBeenCalledOnce();
    expect(startVibration).not.toHaveBeenCalled();
  });

  it('停止口述和成稿自动写入成功均不触发打字震动', async () => {
    const { controller, session, insertText, done } = await prepared({ keyboardVisible: true });
    controller.dictationUndo.recorded = vi.fn();
    controller.scheduleObservation = vi.fn();
    controller.announceRunInserted = vi.fn();
    controller.voicePhase = 'listening';
    controller.voiceKeyHintSeen = true;
    session.stop = vi.fn();
    controller.voicePressOut(1, false);
    expect(session.stop).toHaveBeenCalledOnce();
    insertText.mockResolvedValueOnce(true);
    done();
    await Promise.resolve();
    clearTimeout(controller.succeededTimer);
    expect(insertText).toHaveBeenCalledWith('private');
    expect(controller.recordHistory).toHaveBeenCalledOnce();
    expect(controller.dictationUndo.recorded).toHaveBeenCalledOnce();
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
    const { auth, insertText, done } = await prepared({ keyboardVisible: true });
    done();
    auth.accessToken = 'second';
    await Promise.resolve();
    expect(insertText).toHaveBeenCalledWith('private');
    expect(copy).not.toHaveBeenCalled();
  });
  it('未换号重挂后宿主拒绝插入时仍复制原文', async () => {
    const { controller, session, insertText, done } = await prepared({ keyboardVisible: true });
    controller.detachedSession = session;
    controller.reattachRun();
    done();
    await Promise.resolve();
    expect(insertText).toHaveBeenCalledWith('private');
    expect(copy).toHaveBeenCalledWith('private');
  });
});

it('opens on voice without forgetting the typing layout or restoring a removed pane', async () => {
  const { controller } = await prepared();
  const english = { type: 'ime', id: 'ime:en-US:qwerty', layout: 'qwerty', locale: 'en-US' };
  const voice = { type: 'voice', id: 'voice' };
  const keyboards = [english, voice];
  controller.store.readText = () => JSON.stringify({ keyboards });
  controller.readKeyboardFile = () => ({ selectedKeyboardId: english.id });
  controller.writeKeyboardFile = vi.fn();
  controller.reloadKeyboardRoster();
  expect(controller.activeKeyboardId()).toBe('voice');
  controller.selectKeyboard(english.id);
  expect(controller.activeKeyboardId()).toBe(english.id);
  controller.reloadKeyboardRoster();
  expect(controller.activeKeyboardId()).toBe('voice');
  expect(controller.selectedTypingKeyboard()?.id).toBe(english.id);
  expect(controller.writeKeyboardFile).toHaveBeenCalledTimes(1);
  keyboards.pop();
  controller.reloadKeyboardRoster();
  expect(controller.activeKeyboardId()).toBe(english.id);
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
      queuedNotices: [],
      waitingLearning: [],
      noticeTimer: null,
      versionNotice: null,
      noticeSeq: 0,
    });
    return fixture;
  }

  it('routes upgrades through the signed-in host', async () => {
    const { controller } = await visible();
    controller.context.startAbility = vi.fn(async () => undefined);
    controller.upgradeAction().perform();
    expect(controller.context.startAbility).toHaveBeenCalledWith({
      abilityName: 'EntryAbility',
      bundleName: 'pressay',
      uri: 'pressay://purchases',
    });
  });

  it.each([true, false])(
    'retains the review on fallback and manual copy (copied=%s)',
    async (copied) => {
      const { controller, session } = await visible();
      if (!copied) copy.mockRejectedValueOnce(new Error('denied'));
      session.callbacks.onDone({ text: 'private', quality: 'formatted', partialAsr: true });
      await Promise.resolve();
      await Promise.resolve();
      expect(controller.notice.text).toBe('check_dictation\n' + (copied ? 'copied' : 'copyFailed'));
      expect(controller.recordHistory).toHaveBeenCalledWith(
        'a',
        expect.objectContaining({ text: 'private', status: copied ? 'copied' : 'failed' }),
      );
      controller.noticeAction(controller.notice.id);
      await Promise.resolve();
      expect(controller.notice.text).toBe('check_dictation\ncopied');
      expect(controller.recordHistory).toHaveBeenCalledOnce();
      controller.clearAllNotices();
    },
  );

  it.each([true, false])(
    'restores a detached receipt only for its original login (changed=%s)',
    async (changed) => {
      const { controller, session, auth, done } = await visible();
      controller.keyboardVisible = false;
      controller.detachedSession = session;
      copy.mockImplementationOnce(() => {
        throw new Error('denied');
      });
      done();
      expect(controller.recordHistory).toHaveBeenCalledWith(
        'a',
        expect.objectContaining({ status: 'failed' }),
      );
      if (changed) auth.accessToken = 'second';
      controller.keyboardVisible = true;
      controller.restoreReceipt();
      expect(controller.notice?.text).toBe(changed ? undefined : 'copyFailed');
      expect(controller.pendingReceipt).toBeNull();
      controller.clearAllNotices();
    },
  );

  it('keeps delivery receipts in order ahead of quota updates', async () => {
    const { controller } = await visible();
    controller.showNotice('first', 'info', 'delivery');
    controller.showNotice('low', 'warning', 'quota');
    controller.showNotice('second', 'info', 'delivery');
    controller.showNotice('empty', 'warning', 'quota');
    expect(controller.notice.text).toBe('first');
    controller.clearNotice();
    expect(controller.notice.text).toBe('second');
    controller.clearNotice();
    expect(controller.notice.text).toBe('empty');
    controller.clearAllNotices();
  });

  it.each([true, false])('停录计时跨越识别结束，直到编辑器或复制返回 (insert=%s)', async (ok) => {
    const { controller, session, insertText, done } = await visible();
    controller.dictationUndo.recorded = vi.fn();
    controller.scheduleObservation = vi.fn();
    controller.announceRunInserted = vi.fn();
    let resolveInsert!: (ok: boolean) => void;
    let resolveCopy!: () => void;
    insertText.mockImplementationOnce(
      () =>
        new Promise<boolean>((resolve) => {
          resolveInsert = resolve;
        }),
    );
    if (!ok)
      copy.mockImplementationOnce(
        () =>
          new Promise<undefined>((resolve) => {
            resolveCopy = () => resolve(undefined);
          }),
      );
    vi.useFakeTimers();
    try {
      session.callbacks.onStopped();
      vi.advanceTimersByTime(1300);
      session.callbacks.onPhase('idle', true);
      done();
      vi.advanceTimersByTime(699);
      expect(controller.notice).toBeNull();
      vi.advanceTimersByTime(1);
      expect(controller.notice?.text).toBe('backupSlow');
      const id = controller.notice.id;
      resolveInsert(ok);
      await Promise.resolve();
      if (!ok) {
        expect(controller.notice?.id).toBe(id);
        resolveCopy();
        await Promise.resolve();
        expect(controller.notice?.action).toBe('copyResult');
      } else expect(controller.notice).toBeNull();
      expect(controller.deliveryWait).toBeNull();
    } finally {
      controller.clearAllNotices();
      vi.useRealTimers();
    }
  });

  it('额度提示跨越交付，不重复展示或覆盖后续任务', async () => {
    const { controller, session } = await visible();
    vi.useFakeTimers();
    try {
      session.usedQuotaBackup = true;
      session.callbacks.onStopped();
      vi.advanceTimersByTime(2000);
      expect(controller.notice?.text).toBe('backupTitle\nbackupSlow');
      session.callbacks.onPhase('idle', true);
      expect(controller.notice?.kind).toBe('file-asr');
      controller.clearNotice();
      session.callbacks.onStopped();
      vi.advanceTimersByTime(2000);
      expect(controller.notice).toBeNull();
      controller.endDeliveryWait(session);
      session.running = false;
      controller.prepareRun(false);
      expect(controller.session).not.toBe(session);
      controller.session.callbacks.onStopped();
      controller.endDeliveryWait(session);
      vi.advanceTimersByTime(2000);
      expect(controller.notice?.text).toBe('backupSlow');
    } finally {
      controller.clearAllNotices();
      vi.useRealTimers();
    }
  });

  it('旧任务的复制回执不得覆盖下一轮的慢提示', async () => {
    const { controller, session, done } = await visible();
    let finish!: () => void;
    copy.mockImplementationOnce(
      () =>
        new Promise<undefined>((resolve) => {
          finish = () => resolve(undefined);
        }),
    );
    vi.useFakeTimers();
    try {
      session.callbacks.onStopped();
      session.callbacks.onPhase('idle', true);
      done();
      await vi.advanceTimersByTimeAsync(0);
      session.running = false;
      controller.prepareRun(false);
      controller.session.callbacks.onStopped();
      vi.advanceTimersByTime(2000);
      const id = controller.notice.id;
      finish();
      await vi.advanceTimersByTimeAsync(0);
      expect(controller.notice?.id).toBe(id);
      expect(controller.notice?.text).toBe('backupSlow');
    } finally {
      controller.clearAllNotices();
      vi.useRealTimers();
    }
  });

  it('重试覆盖等待提示，手动重试不重新计时', async () => {
    const { controller, session } = await visible();
    vi.useFakeTimers();
    try {
      session.callbacks.onStopped();
      vi.advanceTimersByTime(1999);
      session.callbacks.onRetry(false);
      expect(controller.notice?.text).toBe('asrPending');
      vi.advanceTimersByTime(5000);
      expect(controller.notice?.text).toBe('asrPending');
      expect(controller.deliveryWait).toBeNull();
    } finally {
      controller.clearAllNotices();
      vi.useRealTimers();
    }
  });

  it('提前交付、取消及隐藏键盘后不补发慢提示', async () => {
    vi.useFakeTimers();
    try {
      for (const terminal of ['delivered', 'cancelled', 'hidden']) {
        const { controller, session, done } = await visible();
        session.callbacks.onStopped();
        vi.advanceTimersByTime(1999);
        if (terminal === 'hidden') controller.clearAllNotices();
        else if (terminal === 'cancelled') session.callbacks.onPhase('idle');
        else {
          session.callbacks.onPhase('idle', true);
          done();
          await vi.advanceTimersByTimeAsync(0);
        }
        vi.advanceTimersByTime(1);
        expect(controller.notice?.kind).not.toBe('file-asr');
        expect(controller.deliveryWait).toBeNull();
        controller.clearAllNotices();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it('resumes a learning receipt after delivery and rejects stale actions', async () => {
    const { controller } = await visible();
    vi.useFakeTimers();
    try {
      const perform = vi.fn();
      controller.showNotice('Pressay', 'info', 'learning', { label: 'Undo', perform });
      const id = controller.notice.id;
      controller.noticeVisibility(id, false);
      vi.advanceTimersByTime(6500);
      expect(controller.notice.id).toBe(id);
      controller.noticeVisibility(id, true);
      vi.advanceTimersByTime(2000);
      controller.showNotice('Copy', 'info', 'delivery');
      controller.noticeAction(id);
      expect(perform).not.toHaveBeenCalled();
      vi.advanceTimersByTime(5000);
      expect(controller.notice.id).toBe(id);
      vi.advanceTimersByTime(2999);
      expect(controller.notice.id).toBe(id);
      vi.advanceTimersByTime(1);
      expect(controller.notice).toBeNull();
      controller.noticeAction(id);
      expect(perform).not.toHaveBeenCalled();
    } finally {
      controller.clearAllNotices();
      vi.useRealTimers();
    }
  });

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
  let selected = false;
  const selectByRangeSync = vi.fn();
  Object.assign(controller, {
    selectionBegin: 0,
    selectionEnd: 0,
    client: {
      selectByRangeSync,
      getForwardSync: () => '',
      getBackwardSync: () => (selected ? '' : '全部内容'),
    },
  });
  const anchor = controller.readRewriteRange('all');
  controller.selectionEnd = 3;
  expect(controller.selectRewriteRange('all', '全部内容', 'replace', anchor)).toBeNull();
  expect(selectByRangeSync).not.toHaveBeenCalled();
  controller.selectionEnd = 0;
  expect(controller.selectRewriteRange('all', '全部内容', 'replace', anchor)).toBeNull();
  selectByRangeSync.mockImplementation(() => {
    selected = true;
  });
  expect(controller.selectRewriteRange('all', '全部内容', 'replace', anchor)?.text).toBe(
    '全部内容',
  );
  expect(selectByRangeSync).toHaveBeenCalledWith({ start: 0, end: 4 });
});

it('原有选区恰好覆盖素材才允许覆盖', async () => {
  const { controller } = await prepared();
  let start = 0;
  Object.assign(controller, {
    selectionBegin: 0,
    selectionEnd: 2,
    client: {
      selectByRangeSync: (range: { start: number }) => {
        start = range.start;
      },
      getForwardSync: () => '原文'.slice(0, start),
      getBackwardSync: () => '',
    },
  });
  const anchor = controller.readRewriteRange('all');
  expect(controller.selectRewriteRange('all', '原文', 'replace', anchor)?.text).toBe('原文');
  expect(controller.selectRewriteRange('all', '原文', 'insert', anchor)).toBeNull();
});

it.each(['dictation', 'translation'])(
  '鸿蒙 %s 隐藏键盘后完成交接不受本地采音五秒上限影响',
  async (mode) => {
    const { controller, session } = await prepared();
    vi.useFakeTimers();
    try {
      session.stop = vi.fn();
      controller.run.mode = mode;
      session.transferringCapture = true;
      session.hostCaptureActive = false;
      controller.detachOrCancelRun();
      await vi.advanceTimersByTimeAsync(1200);
      session.hostCaptureActive = true;
      await vi.advanceTimersByTimeAsync(60000);
      expect(controller.detachedSession).toBe(session);
      expect(session.stop).not.toHaveBeenCalled();
      expect(session.cancel).not.toHaveBeenCalled();
      controller.reattachRun();
      expect(controller.detachedSession).toBeNull();
      expect(session.cancel).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  },
);

it('leaving the host cancels speech unless a purchase or capture transfer owns the transition', async () => {
  const { controller, session } = await prepared();
  controller.detachOrCancelRun();
  expect(session.cancel).toHaveBeenCalledOnce();
  expect(controller.detachedSession).not.toBe(session);
});

describe('HarmonyOS input session isolation', () => {
  async function fixture() {
    copy.mockClear();
    const state = await prepared({ keyboardVisible: true });
    const { controller } = state;
    const { DictationUndo } = await import('../../harmony/entry/src/main/ets/ime/DictationUndo');
    Object.assign(controller, {
      dictationUndo: new DictationUndo(),
      stopCoachPolling: vi.fn(),
      resetPress: vi.fn(),
      compactHistoryOnce: vi.fn(),
      clearAllNotices: vi.fn(),
      refreshCoach: vi.fn(),
      reflectVersionPolicy: vi.fn(),
      warmForKeyboard: vi.fn(),
      scheduleObservation: vi.fn(),
      announceRunInserted: vi.fn(),
      showCopyReceipt: vi.fn(),
      reportRunTerminal: vi.fn(),
    });
    const next = {
      getEditorAttributeSync: () => ({ inputPattern: 1, bundleName: 'external', enterKeyType: 1 }),
      insertText: vi.fn(async () => true),
      getForwardSync: () => 'prefix private',
      deleteForwardSync: vi.fn(),
    };
    const switchField = () => controller.onInputStart({}, next);
    return { ...state, next, switchField };
  }

  it('cancels the old run even when the next input starts without inputStop', async () => {
    const { controller, session, done, next, switchField } = await fixture();
    switchField();
    done();
    expect(next.insertText).not.toHaveBeenCalled();
    expect(copy).not.toHaveBeenCalled();
    expect(session.cancel).toHaveBeenCalledOnce();
    expect(controller.reportRunTerminal).toHaveBeenCalledWith(expect.anything(), 'run_cancelled');
  });

  it('keeps a capture handover detached when another field opens', async () => {
    const { controller, session, next, switchField, done } = await fixture();
    session.transferringCapture = true;
    controller.handleInputStop();
    switchField();
    expect(session.cancel).not.toHaveBeenCalled();
    expect(controller.detachedSession).toBe(session);
    controller.clearDetachedStop();
    done();
    await Promise.resolve();
    expect(next.insertText).not.toHaveBeenCalled();
    expect(controller.reportDelivery).toHaveBeenCalledOnce();
  });

  it('discards an in-flight command when inputStart replaces the editor', async () => {
    const { controller, session, switchField } = await fixture();
    session.running = false;
    controller.run = null;
    controller.rewriting = true;
    controller.rewriteGeneration = 1;
    const target = { eventId: 'old' };
    controller.rewriteTarget = target;
    const cancel = vi.fn();
    controller.activeRewrite = { cancel };
    switchField();
    expect(cancel).toHaveBeenCalledOnce();
    expect(controller.rewriteGeneration).toBe(2);
    expect(controller.reportRunTerminal).toHaveBeenCalledWith(target, 'run_cancelled');
  });

  it.each(['success', 'failure', 'rejection'])(
    'isolates a late insert %s from an identical suffix in the next field',
    async (outcome) => {
      const { controller, session, done, next, insertText, switchField } = await fixture();
      let settle!: () => void;
      insertText.mockReturnValueOnce(
        new Promise<boolean>((resolve, reject) => {
          settle = () => {
            if (outcome === 'rejection') reject(new Error('editor gone'));
            else resolve(outcome === 'success');
          };
        }),
      );
      session.running = false;
      done();
      expect(insertText).toHaveBeenCalledOnce();
      controller.handleInputStop();
      switchField();
      settle();
      await Promise.resolve();
      await Promise.resolve();
      controller.undoDictation();
      expect(next.deleteForwardSync).not.toHaveBeenCalled();
      expect(next.insertText).not.toHaveBeenCalled();
      expect(copy).not.toHaveBeenCalled();
      expect(controller.scheduleObservation).not.toHaveBeenCalled();
      expect(controller.announceRunInserted).not.toHaveBeenCalled();
      expect(controller.showCopyReceipt).not.toHaveBeenCalled();
      expect(controller.recordHistory).toHaveBeenCalledOnce();
      expect(controller.reportDelivery).toHaveBeenCalledOnce();
      expect(controller.reportDelivery.mock.calls[0][1]).toBe(
        outcome === 'success' ? 'inserted' : 'failed',
      );
    },
  );
});
