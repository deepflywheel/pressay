vi.mock('../../src/main/telemetry/client-event-outbox/index.js', () => ({
  clientEventOutbox: {
    enqueue: async (body: unknown) =>
      (mocks.recordClientEvent as (...args: unknown[]) => unknown)(await mocks.accessToken(), body),
  },
}));
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * Direct observation window.
 *
 * The mechanisms aligned with Typeless are listed here: windowing conditions, four types of end conditions, no changes and no reporting for major changes.
 * The shape of the reporting body, the receipt upon learning, the cancellation upon deletion. Helper, interfaces, and dictionary all use substitutes, and time is represented with a fake clock.
 */

const mocks = vi.hoisted(() => {
  type Listener = (...args: never[]) => void;
  /** Minimum Event Emitter: The top-level import cannot be obtained in the hoisted block, and other capabilities of EventEmitter are not required. */
  const emitter = () => {
    const listeners = new Map<string, Set<Listener>>();
    return {
      on(event: string, listener: Listener) {
        const set = listeners.get(event) ?? new Set<Listener>();
        set.add(listener);
        listeners.set(event, set);
        return this;
      },
      off(event: string, listener: Listener) {
        listeners.get(event)?.delete(listener);
        return this;
      },
      emit(event: string, ...args: unknown[]) {
        for (const listener of [...(listeners.get(event) ?? [])])
          (listener as (...a: unknown[]) => void)(...args);
        return true;
      },
      removeAllListeners() {
        listeners.clear();
        return this;
      },
    };
  };
  const helper = Object.assign(emitter(), {
    fieldContext: vi.fn(),
    setReturnObservation: vi.fn(async () => undefined),
  });
  return {
    helper,
    dictionaryCandidates: vi.fn(),
    recordClientEvent: vi.fn(async () => ({ ok: true })),
    accessToken: vi.fn(async () => 'token'),
    learn: vi.fn(() => [] as { id: string; word: string }[]),
    remove: vi.fn(),
    syncRequest: vi.fn(async () => undefined),
    logger: { event: vi.fn(), log: vi.fn() },
    guardValid: true,
  };
});

vi.mock('../../src/main/system/native-helper.js', () => ({ nativeHelper: mocks.helper }));
vi.mock('../../src/main/api/api-client.js', () => ({
  apiClient: {
    dictionaryCandidates: mocks.dictionaryCandidates,
    recordClientEvent: mocks.recordClientEvent,
  },
}));
vi.mock('../../src/main/account/auth-store.js', () => ({
  authStore: { accessToken: mocks.accessToken },
}));
vi.mock('../../src/main/dictionary/dictionary-store.js', () => ({
  dictionaryStore: { learn: mocks.learn, remove: mocks.remove },
}));
vi.mock('../../src/main/dictionary/dictionary-sync.js', () => ({
  dictionarySync: { request: mocks.syncRequest },
}));
vi.mock('../../src/main/diagnostics/logger.js', () => ({ logger: mocks.logger }));
vi.mock('../../src/main/storage/local-data.js', () => ({
  ownerEpoch: { guard: () => ({ ownerId: 'owner', valid: () => mocks.guardValid }) },
}));

const {
  DictionaryObservation,
  OBSERVATION_IDLE_MS,
  OBSERVATION_POLL_MS,
  OBSERVATION_OPEN_DELAY_MS,
  analyzeModification,
  observationSkipReason,
} = await import('../../src/main/dictionary/dictionary-observation.js');

const INSERTED = '今天中国人民共和过成立了';
const TARGET = 'field-1';

function field(content: string, overrides: Record<string, unknown> = {}) {
  return {
    readable: true,
    reason: null,
    focusTargetId: 'field-1',
    appBundleId: 'com.example.notes',
    appName: 'Notes',
    appPid: 42,
    editable: true,
    secure: false,
    fullFieldContent: content,
    cursorOffset: content.length,
    ...overrides,
  };
}

async function flush(): Promise<void> {
  for (let index = 0; index < 8; index += 1) await Promise.resolve();
}

async function tick(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms);
  await flush();
}

/** Windowing requires waiting for 200ms (consistent with Typeless): This period must be completed under a fake clock. */
async function openWindow(
  observation: {
    open(input: Parameters<InstanceType<typeof DictionaryObservation>['open']>[0]): Promise<void>;
  },
  input: Parameters<InstanceType<typeof DictionaryObservation>['open']>[0],
): Promise<void> {
  const opening = observation.open(input);
  await tick(OBSERVATION_OPEN_DELAY_MS);
  await opening;
}

describe('大改判据', () => {
  it('新正文短于原正文 20%、删除过半或改动量超两倍都是大改；一个词的替换不是', () => {
    const original = '记录：今天中国人民共和过成立了，我们讨论了定位。';

    expect(analyzeModification(original, '记录：').isLargeModify).toBe(true);
    expect(
      analyzeModification(original, '记录：今天中国人民共和国成立了，我们讨论了定位。')
        .isLargeModify,
    ).toBe(false);
    expect(
      analyzeModification(original, `${original}${'补写了很多很多的内容'.repeat(12)}`)
        .isLargeModify,
    ).toBe(true);
    expect(
      analyzeModification(
        original,
        '完全另写了一段与原来毫无关系的文字并且更长一些以避开长度判据。',
      ).isLargeModify,
    ).toBe(true);
  });

  it('开窗条件：可读、非安全、可编辑、整框含写入文字、控件一致', () => {
    expect(observationSkipReason(null, INSERTED, TARGET)).toBe('field_unreadable');
    expect(
      observationSkipReason(
        field('', { readable: false, reason: 'selection_too_long' }),
        INSERTED,
        TARGET,
      ),
    ).toBe('selection_too_long');
    expect(observationSkipReason(field(INSERTED, { secure: true }), INSERTED, TARGET)).toBe(
      'secure',
    );
    expect(observationSkipReason(field(INSERTED, { editable: false }), INSERTED, TARGET)).toBe(
      'not_editable',
    );
    expect(observationSkipReason(field('别的内容'), INSERTED, TARGET)).toBe(
      'inserted_text_missing',
    );
    // When the application splits paragraphs into nodes or inserts zero-width markers, the entire box is still considered to contain written text (consistent with Typeless).
    expect(
      observationSkipReason(
        field(`前文\n${INSERTED.slice(0, 3)}\u200B\n${INSERTED.slice(3)}`),
        INSERTED,
        TARGET,
      ),
    ).toBeNull();
    expect(
      observationSkipReason(field(INSERTED, { focusTargetId: 'field-2' }), INSERTED, TARGET),
    ).toBe('target_changed');
    expect(observationSkipReason(field(INSERTED), INSERTED, TARGET)).toBeNull();
  });
});

describe('观察窗', () => {
  let observation: InstanceType<typeof DictionaryObservation>;

  it.each([
    ['track_timeout', INSERTED, 'unmodified'],
    ['press_enter', '完全重写的文字', 'modified'],
    ['clear_input_box', '', null],
    ['switch_input_box', INSERTED, null],
  ] as const)('观察确认 %s 独立于词典是否学到词', async (reason, content, expected) => {
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
    await openWindow(observation, {
      insertedText: INSERTED,
      targetId: TARGET,
      runId: '00000000-0000-4000-8000-000000000001',
      startKeyPressedAt: '2026-10-21T16:03:04.567Z',
    });
    if (content !== INSERTED) {
      mocks.helper.fieldContext.mockResolvedValue(field(content));
      await tick(OBSERVATION_POLL_MS);
    }
    observation.close(reason);
    await flush();
    if (expected === null) expect(mocks.recordClientEvent).not.toHaveBeenCalled();
    else
      expect(mocks.recordClientEvent).toHaveBeenCalledWith(
        'token',
        expect.objectContaining({
          eventId: '00000000-0000-4000-8000-000000000001',
          mode: 'dictation',
          dictationObservation: expected,
          startKeyPressedAt: '2026-10-21T16:03:04.567Z',
        }),
      );
  });

  it.each(['changed', 'unreadable', 'cleared'])(
    'Enter 重读最终快照：%s 不使用上一次未修改采样',
    async (state) => {
      mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
      await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run' });
      mocks.helper.fieldContext.mockResolvedValue(
        state === 'unreadable' ? null : field(state === 'cleared' ? '' : '刚刚修改的新文字'),
      );
      observation.close('press_enter');
      await flush();
      if (state === 'changed')
        expect(mocks.recordClientEvent).toHaveBeenCalledWith(
          'token',
          expect.objectContaining({ dictationObservation: 'modified' }),
        );
      else expect(mocks.recordClientEvent).not.toHaveBeenCalled();
    },
  );

  it('采样中断或账户变化不确认未修改', async () => {
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run' });
    mocks.helper.fieldContext.mockResolvedValue(null);
    await tick(OBSERVATION_POLL_MS);

    expect(mocks.recordClientEvent).not.toHaveBeenCalled();
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run' });
    mocks.guardValid = false;
    observation.close('track_timeout');
    await flush();

    expect(mocks.recordClientEvent).not.toHaveBeenCalled();
  });

  it.each(['cleared', 'unreadable', 'rejected', 'focus_changed', 'app_changed', 'other_secure'])(
    'Enter 后 %s 不丢失已观察到的纠错确认',
    async (state) => {
      const after = '今天中国人民共和国成立了';
      mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
      await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run' });
      mocks.helper.fieldContext.mockResolvedValue(field(after));
      await tick(OBSERVATION_POLL_MS);
      mocks.dictionaryCandidates.mockResolvedValue({
        ok: true,
        data: { candidates: [{ word: '共和国', heardAs: '共和过' }] },
      });
      mocks.learn.mockReturnValue([{ id: 'entry-1', word: '共和国' }]);
      if (state === 'rejected')
        mocks.helper.fieldContext.mockRejectedValue(new Error('unavailable'));
      else
        mocks.helper.fieldContext.mockResolvedValue(
          state === 'unreadable'
            ? null
            : field(state === 'cleared' ? '' : after, {
                ...(state === 'focus_changed' ? { focusTargetId: 'field-2' } : {}),
                ...(state === 'app_changed' ? { appBundleId: 'com.other' } : {}),
                ...(state === 'other_secure'
                  ? { secure: true, readable: false, focusTargetId: 'field-2' }
                  : {}),
              }),
        );
      mocks.helper.emit('keys', ['Return']);
      await flush();

      expect(mocks.recordClientEvent).toHaveBeenCalledExactlyOnceWith(
        'token',
        expect.objectContaining({ dictationObservation: 'modified' }),
      );
      expect(mocks.dictionaryCandidates).toHaveBeenCalledWith(
        'token',
        expect.objectContaining({ after: { fullFieldContent: after } }),
      );
      expect(mocks.learn).toHaveBeenCalled();
    },
  );

  it('Enter 收尾时原输入框变为安全输入，已采集的修改也不再确认或提交学词', async () => {
    mocks.dictionaryCandidates.mockResolvedValue({ ok: true, data: { candidates: [] } });
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run' });
    mocks.helper.fieldContext.mockResolvedValue(field('今天中国人民共和国成立了'));
    await tick(OBSERVATION_POLL_MS);
    mocks.helper.fieldContext.mockResolvedValue(
      field('', { secure: true, readable: false, reason: 'secure' }),
    );
    mocks.helper.emit('keys', ['Return']);
    await flush();

    expect(observation.observing).toBe(false);
    expect(mocks.recordClientEvent).not.toHaveBeenCalled();
    expect(mocks.dictionaryCandidates).not.toHaveBeenCalled();
    expect(mocks.learn).not.toHaveBeenCalled();
  });

  it.each([
    field('', { readable: false, reason: 'composing' }),
    field("今天中国人民he'kang成立了"),
  ])('waits for committed text after a provisional sample %#', async (preedit) => {
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run' });
    mocks.helper.fieldContext.mockResolvedValue(preedit);
    await tick(OBSERVATION_POLL_MS);
    expect(observation.observing).toBe(true);
    const after = '今天中国人民共和国成立了';
    mocks.helper.fieldContext.mockResolvedValue(field(after));
    mocks.dictionaryCandidates.mockResolvedValue({ ok: true, data: { candidates: [] } });
    await tick(OBSERVATION_POLL_MS);
    mocks.helper.fieldContext.mockResolvedValue(field(''));
    await tick(OBSERVATION_POLL_MS);
    expect(mocks.dictionaryCandidates).toHaveBeenCalledTimes(1);
    expect(mocks.dictionaryCandidates).toHaveBeenCalledWith(
      'token',
      expect.objectContaining({ after: { fullFieldContent: after } }),
    );
  });

  it.each(['enter', 'timeout', 'switch', 'clear'])(
    'drops provisional and stale edits on %s',
    async (end) => {
      mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
      await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run' });
      mocks.helper.fieldContext.mockResolvedValue(field('今天中国人民共和国成立了'));
      await tick(OBSERVATION_POLL_MS);
      mocks.helper.fieldContext.mockResolvedValue(field("今天中国人民he'kang成立了"));
      if (end === 'enter') mocks.helper.emit('keys', ['Return']);
      else {
        await tick(OBSERVATION_POLL_MS);
        if (end === 'switch') observation.close('switch_input_box');
        if (end === 'clear') mocks.helper.fieldContext.mockResolvedValue(field(''));
        await tick(OBSERVATION_IDLE_MS + OBSERVATION_POLL_MS);
      }
      await flush();
      expect(observation.observing).toBe(false);
      expect(mocks.dictionaryCandidates).not.toHaveBeenCalled();
      expect(mocks.recordClientEvent).not.toHaveBeenCalled();
    },
  );

  it('Enter 捕获轮询间的纠错，学词与确认共用最终快照', async () => {
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run' });
    const after = '今天中国人民共和国成立了';
    mocks.helper.fieldContext.mockResolvedValue(field(after));
    mocks.dictionaryCandidates.mockResolvedValue({ ok: true, data: { candidates: [] } });
    mocks.helper.emit('keys', ['Return']);
    await flush();

    expect(mocks.recordClientEvent).toHaveBeenCalledWith(
      'token',
      expect.objectContaining({ dictationObservation: 'modified' }),
    );
    expect(mocks.dictionaryCandidates).toHaveBeenCalledWith(
      'token',
      expect.objectContaining({ after: { fullFieldContent: after } }),
    );
  });

  it('Enter 最终快照已撤销纠错时确认未修改，不用旧纠错学词', async () => {
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run' });
    mocks.helper.fieldContext.mockResolvedValue(field('今天中国人民共和国成立了'));
    await tick(OBSERVATION_POLL_MS);
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
    mocks.helper.emit('keys', ['Return']);
    await flush();

    expect(mocks.recordClientEvent).toHaveBeenCalledWith(
      'token',
      expect.objectContaining({ dictationObservation: 'unmodified' }),
    );
    expect(mocks.dictionaryCandidates).not.toHaveBeenCalled();
  });

  it('Enter 等待最终采样时账户失效，不确认也不学词', async () => {
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run' });
    mocks.helper.fieldContext.mockImplementation(async () => {
      mocks.guardValid = false;
      return field('今天中国人民共和国成立了');
    });
    mocks.helper.emit('keys', ['Return']);
    await flush();

    expect(mocks.recordClientEvent).not.toHaveBeenCalled();
    expect(mocks.dictionaryCandidates).not.toHaveBeenCalled();
  });

  beforeEach(() => {
    vi.useFakeTimers();
    mocks.helper.fieldContext.mockReset();
    mocks.helper.setReturnObservation.mockClear();
    mocks.dictionaryCandidates.mockReset();
    mocks.recordClientEvent.mockClear();
    mocks.learn.mockReset().mockReturnValue([]);
    mocks.remove.mockReset();
    mocks.syncRequest.mockClear();
    mocks.guardValid = true;
    observation = new DictionaryObservation();
  });

  afterEach(() => {
    observation.close('switch_input_box');
    vi.useRealTimers();
  });

  it('整框不含写入文字就不开窗，本次不学', async () => {
    mocks.helper.fieldContext.mockResolvedValue(field('别的内容'));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run-1' });

    expect(observation.observing).toBe(false);
    expect(mocks.helper.setReturnObservation).not.toHaveBeenCalled();
    expect(mocks.logger.event).toHaveBeenCalledWith(
      'info',
      expect.objectContaining({
        eventName: 'dictionary.observation.skipped',
        attrs: { 'dictionary.observation_skip_reason': 'inserted_text_missing' },
      }),
    );
  });

  it('写入完成后等 200ms 才读一次输入框，只读一次不重试（与 Typeless 一致）', async () => {
    mocks.helper.fieldContext.mockResolvedValue(field(`记录：${INSERTED}`));
    const opening = observation.open({ insertedText: INSERTED, targetId: TARGET, runId: 'run-1' });
    await flush();

    expect(mocks.helper.fieldContext).not.toHaveBeenCalled();
    await tick(OBSERVATION_OPEN_DELAY_MS);
    await opening;

    expect(mocks.helper.fieldContext).toHaveBeenCalledExactlyOnceWith(TARGET);
    expect(observation.observing).toBe(true);
  });

  it('开窗前切到同应用且含同样文字的另一输入框，拒绝开窗和出网', async () => {
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED, { focusTargetId: 'field-2' }));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run-1' });

    expect(mocks.helper.fieldContext).toHaveBeenCalledExactlyOnceWith(TARGET);
    expect(observation.observing).toBe(false);
    expect(mocks.helper.setReturnObservation).not.toHaveBeenCalled();
    expect(mocks.dictionaryCandidates).not.toHaveBeenCalled();
  });

  it('新交付开始时作废等待中的旧观察窗，即使新交付随后没有可观察目标', async () => {
    const opening = observation.open({
      insertedText: INSERTED,
      targetId: TARGET,
      runId: 'old-run',
    });
    observation.close('switch_input_box');
    await tick(OBSERVATION_OPEN_DELAY_MS);
    await opening;

    expect(mocks.helper.fieldContext).not.toHaveBeenCalled();
    expect(observation.observing).toBe(false);
  });

  it('距最近一次修改 15 秒无动静即结束；没改就不上报', async () => {
    mocks.helper.fieldContext.mockResolvedValue(field(`记录：${INSERTED}`));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run-1' });

    expect(observation.observing).toBe(true);
    expect(mocks.helper.setReturnObservation).toHaveBeenCalledWith(true);

    await tick(OBSERVATION_IDLE_MS + OBSERVATION_POLL_MS);

    expect(observation.observing).toBe(false);
    expect(mocks.dictionaryCandidates).not.toHaveBeenCalled();
    expect(mocks.helper.setReturnObservation).toHaveBeenLastCalledWith(false);
    expect(mocks.logger.event).toHaveBeenCalledWith(
      'info',
      expect.objectContaining({
        eventName: 'dictionary.observation.ended',
        attrs: expect.objectContaining({
          'dictionary.observation_end_reason': 'track_timeout',
          'dictionary.observation_outcome_kind': 'not_modified',
        }),
      }),
    );
  });

  it('用户改对一个词：超时结束后上报开窗快照与结束全文，学到即逐条回执', async () => {
    const before = `记录：${INSERTED}`;
    const after = '记录：今天中国人民共和国成立了';
    mocks.helper.fieldContext.mockResolvedValueOnce(field(before));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run-1' });
    mocks.helper.fieldContext.mockResolvedValue(field(after));
    mocks.dictionaryCandidates.mockResolvedValue({
      ok: true,
      data: { candidates: [{ word: '共和国', heardAs: '共和过' }] },
    });
    mocks.learn.mockReturnValue([{ id: 'entry-1', word: '共和国' }]);

    // The first polling detects the modification, and the timer starts counting from this moment.
    await tick(OBSERVATION_POLL_MS);

    expect(observation.observing).toBe(true);

    await tick(OBSERVATION_IDLE_MS + OBSERVATION_POLL_MS);

    expect(observation.observing).toBe(false);

    expect(mocks.dictionaryCandidates).toHaveBeenCalledTimes(1);
    const [token, body] = mocks.dictionaryCandidates.mock.calls[0] as [
      string,
      Record<string, unknown>,
    ];

    expect(token).toBe('token');
    expect(body).toEqual({
      requestId: expect.any(String),
      insertedText: INSERTED,
      before: { fullFieldContent: before },
      after: { fullFieldContent: after },
      application: { name: 'Notes', identifier: 'com.example.notes' },
    });
    expect(mocks.learn).toHaveBeenCalledWith([{ word: '共和国', heardAs: '共和过' }]);
    // Learning only writes locally; the store's local change reaches sync through the debounced entry.
    expect(mocks.syncRequest).not.toHaveBeenCalled();
    // Learn and enter immediately, no receipt required.
  });

  it.each([
    ['选区超限', field('', { readable: false, reason: 'selection_too_long', focusTargetId: null })],
    ['同一框读不到', field('', { readable: false, reason: 'value_unavailable' })],
    ['helper 无响应', null],
  ])('观察中%s即结束，按最后一次有效快照判定，观察确认不确认', async (_label, failed) => {
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
    await openWindow(observation, {
      insertedText: INSERTED,
      targetId: TARGET,
      runId: 'run-failed',
    });
    mocks.helper.fieldContext.mockResolvedValue(field('今天中国人民共和国成立了'));
    await tick(OBSERVATION_POLL_MS);
    mocks.dictionaryCandidates.mockResolvedValue({ ok: true, data: { candidates: [] } });
    mocks.helper.fieldContext.mockResolvedValue(failed);
    await tick(OBSERVATION_POLL_MS);
    await flush();

    expect(observation.observing).toBe(false);
    expect(mocks.dictionaryCandidates).toHaveBeenCalledWith(
      'token',
      expect.objectContaining({
        after: { fullFieldContent: '今天中国人民共和国成立了' },
      }),
    );
    expect(mocks.recordClientEvent).not.toHaveBeenCalled();
  });

  it('同一框变成安全输入即丢弃整窗', async () => {
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: null });
    mocks.helper.fieldContext.mockResolvedValue(field('今天中国人民共和国成立了'));
    await tick(OBSERVATION_POLL_MS);
    mocks.helper.fieldContext.mockResolvedValue(field('', { secure: true, readable: false }));
    await tick(OBSERVATION_POLL_MS);
    await flush();

    expect(observation.observing).toBe(false);
    expect(mocks.dictionaryCandidates).not.toHaveBeenCalled();
  });

  it('大改直接丢弃，不上云', async () => {
    mocks.helper.fieldContext.mockResolvedValueOnce(field(`记录：${INSERTED}`));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: null });
    mocks.helper.fieldContext.mockResolvedValue(field('记'));
    await tick(OBSERVATION_POLL_MS);
    await tick(OBSERVATION_IDLE_MS + OBSERVATION_POLL_MS);

    expect(observation.observing).toBe(false);
    expect(mocks.dictionaryCandidates).not.toHaveBeenCalled();
    expect(mocks.logger.event).toHaveBeenCalledWith(
      'info',
      expect.objectContaining({
        eventName: 'dictionary.observation.ended',
        attrs: expect.objectContaining({ 'dictionary.observation_outcome_kind': 'large_modify' }),
      }),
    );
  });

  it('整框被清空即结束；清空前没改就不上报', async () => {
    mocks.helper.fieldContext.mockResolvedValueOnce(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: null });
    mocks.helper.fieldContext.mockResolvedValue(field(''));
    await tick(OBSERVATION_POLL_MS);

    expect(observation.observing).toBe(false);
    expect(mocks.dictionaryCandidates).not.toHaveBeenCalled();
    expect(mocks.logger.event).toHaveBeenCalledWith(
      'info',
      expect.objectContaining({
        attrs: expect.objectContaining({
          'dictionary.observation_end_reason': 'clear_input_box',
          'dictionary.observation_outcome_kind': 'not_modified',
        }),
      }),
    );
  });

  it('改完再被清空（如点发送按钮）按清空前最后一次快照判定，观察确认不确认', async () => {
    mocks.helper.fieldContext.mockResolvedValueOnce(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run-clear' });
    mocks.helper.fieldContext.mockResolvedValue(field('今天中国人民共和国成立了'));
    mocks.dictionaryCandidates.mockResolvedValue({
      ok: true,
      data: { candidates: [{ word: '共和国', heardAs: '共和过' }] },
    });
    mocks.learn.mockReturnValue([{ id: 'entry-1', word: '共和国' }]);
    await tick(OBSERVATION_POLL_MS);
    mocks.helper.fieldContext.mockResolvedValue(field(''));
    await tick(OBSERVATION_POLL_MS);
    await flush();

    expect(observation.observing).toBe(false);
    expect(mocks.dictionaryCandidates).toHaveBeenCalledWith(
      'token',
      expect.objectContaining({
        after: { fullFieldContent: '今天中国人民共和国成立了' },
      }),
    );
    expect(mocks.learn).toHaveBeenCalledWith([{ word: '共和国', heardAs: '共和过' }]);
    expect(mocks.recordClientEvent).not.toHaveBeenCalled();
  });

  it('焦点换到别的输入框即结束并结算', async () => {
    mocks.helper.fieldContext.mockResolvedValueOnce(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: null });
    mocks.helper.fieldContext.mockResolvedValue(field('别处', { focusTargetId: 'field-2' }));
    await tick(OBSERVATION_POLL_MS);

    expect(observation.observing).toBe(false);
    expect(mocks.logger.event).toHaveBeenCalledWith(
      'info',
      expect.objectContaining({
        attrs: expect.objectContaining({
          'dictionary.observation_end_reason': 'switch_input_box',
          'dictionary.observation_outcome_kind': 'not_modified',
        }),
      }),
    );
  });

  it('按下 Enter 提前结束；改过的正文照常判定', async () => {
    mocks.helper.fieldContext.mockResolvedValueOnce(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: null });
    mocks.helper.fieldContext.mockResolvedValue(field('今天中国人民共和国成立了'));
    mocks.dictionaryCandidates.mockResolvedValue({ ok: true, data: { candidates: [] } });
    await tick(OBSERVATION_POLL_MS);
    mocks.helper.emit('keys', ['Return']);
    await flush();

    expect(observation.observing).toBe(false);
    expect(mocks.dictionaryCandidates).toHaveBeenCalledTimes(1);
    expect(mocks.logger.event).toHaveBeenCalledWith(
      'info',
      expect.objectContaining({
        attrs: expect.objectContaining({
          'dictionary.observation_end_reason': 'press_enter',
          'dictionary.observation_outcome_kind': 'nothing_learned',
        }),
      }),
    );
  });

  it('同词已存在只补误听形时只写本地，不另行直接请求同步', async () => {
    mocks.helper.fieldContext.mockResolvedValueOnce(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: null });
    mocks.helper.fieldContext.mockResolvedValue(field('今天中国人民共和国成立了'));
    mocks.dictionaryCandidates.mockResolvedValue({
      ok: true,
      data: { candidates: [{ word: '共和国', heardAs: '共和过' }] },
    });
    mocks.learn.mockReturnValue([]);
    await tick(OBSERVATION_POLL_MS);
    mocks.helper.emit('keys', ['Return']);
    await flush();

    expect(mocks.learn).toHaveBeenCalledWith([{ word: '共和国', heardAs: '共和过' }]);
    expect(mocks.syncRequest).not.toHaveBeenCalled();
  });

  it('新一次直写开始即按「切换输入框」结束上一窗，同一时刻至多一个窗', async () => {
    mocks.helper.fieldContext.mockResolvedValue(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: 'run-1' });
    const second = `${INSERTED}第二段`;
    mocks.helper.fieldContext.mockResolvedValue(field(second));
    await openWindow(observation, { insertedText: '第二段', targetId: TARGET, runId: 'run-2' });
    await flush();

    expect(observation.observing).toBe(true);
    expect(mocks.logger.event).toHaveBeenCalledWith(
      'info',
      expect.objectContaining({
        operationId: 'run-1',
        attrs: expect.objectContaining({ 'dictionary.observation_end_reason': 'switch_input_box' }),
      }),
    );
  });

  it('判定失败只让这一次学不到：不重试、不提示', async () => {
    mocks.helper.fieldContext.mockResolvedValueOnce(field(INSERTED));
    await openWindow(observation, { insertedText: INSERTED, targetId: TARGET, runId: null });
    mocks.helper.fieldContext.mockResolvedValue(field('今天中国人民共和国成立了'));
    mocks.dictionaryCandidates.mockResolvedValue({ ok: false, action: 'retry', status: 503 });
    await tick(OBSERVATION_POLL_MS);
    await tick(OBSERVATION_IDLE_MS + OBSERVATION_POLL_MS);

    expect(mocks.dictionaryCandidates).toHaveBeenCalledTimes(1);
    expect(mocks.learn).not.toHaveBeenCalled();
  });
});
