import { describe, expect, it, vi } from 'vitest';

import { DraftRevisionMachine } from '../../src/modules/speech-runs/draft-revision-machine.js';

const metrics = { modelMs: 5, attempts: 1, inputTokens: 10, outputTokens: 2 };

describe('DraftRevisionMachine', () => {
  it('严格串行 revision，维持完整 Raw/Formatted，并发到达不丢失', async () => {
    const calls: Array<{ rawHistory: string; formattedSnapshot: string; newRaw: string }> = [];
    const snapshots: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const machine = new DraftRevisionMachine({
      system: 'system',
      boundedSystem: 'sentence-system',
      debounceMs: 0,
      format: async (input) => {
        calls.push(input);
        if (calls.length === 1) await firstGate;
        return {
          formattedText: `${input.formattedSnapshot}${input.newRaw.toUpperCase()}`,
          patch: input.formattedSnapshot
            ? [['insert_after', input.formattedSnapshot, input.newRaw.toUpperCase()]]
            : [['insert_after', '<EOF>', input.newRaw.toUpperCase()]],
          metrics,
          system: input.system,
        };
      },
      onSnapshot: (snapshot) => snapshots.push(snapshot.formattedText),
      onFormatFailure: vi.fn(),
    });
    machine.append('a');
    const flushing = machine.flush({ recoverRaw: true });
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    machine.append('b');
    releaseFirst();
    const final = await flushing;

    expect(calls).toEqual([
      expect.objectContaining({ rawHistory: '', formattedSnapshot: '', newRaw: 'a' }),
      expect.objectContaining({ rawHistory: 'a', formattedSnapshot: 'A', newRaw: 'b' }),
    ]);
    expect(final).toMatchObject({
      revision: 2,
      rawHistory: 'ab',
      formattedText: 'AB',
      acceptedRawChars: 2,
      quality: 'formatted',
    });
    expect(snapshots).toEqual(['A', 'AB']);
    machine.close();
  });

  it('常规批次以 sentence 层提交，stop 排空的尾批直通 full 层', async () => {
    const tiers: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const machine = new DraftRevisionMachine({
      system: 'system',
      boundedSystem: 'sentence-system',
      debounceMs: 0,
      format: async (input) => {
        tiers.push(input.tier);
        if (tiers.length === 1) await firstGate;
        return {
          formattedText: `${input.formattedSnapshot}${input.newRaw}`,
          patch: [['insert_after', '<EOF>', input.newRaw]],
          metrics,
          system: input.system,
        };
      },
      onSnapshot: vi.fn(),
      onFormatFailure: vi.fn(),
    });
    machine.append('a');
    await vi.waitFor(() => expect(tiers).toEqual(['bounded']));
    machine.append('b');
    const flushing = machine.flush({ recoverRaw: true });
    releaseFirst();
    await flushing;

    expect(tiers).toEqual(['bounded', 'full']);
    machine.close();
  });

  it('模型在途期间只保留一个合并 backlog，stop 不逐个清空历史小批次', async () => {
    const calls: string[] = [];
    let releaseFirst!: () => void;
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    const machine = new DraftRevisionMachine({
      system: 'system',
      boundedSystem: 'sentence-system',
      debounceMs: 0,
      format: async (input) => {
        calls.push(input.newRaw);
        if (calls.length === 1) await firstGate;
        return {
          formattedText: `${input.formattedSnapshot}${input.newRaw}`,
          patch: [['insert_after', '<EOF>', input.newRaw]],
          metrics,
          system: input.system,
        };
      },
      onSnapshot: vi.fn(),
      onFormatFailure: vi.fn(),
    });

    machine.append('a');
    await vi.waitFor(() => expect(calls).toEqual(['a']));
    machine.append('b');
    machine.append('c');
    machine.append('d');

    const flushing = machine.flush({ recoverRaw: true });
    releaseFirst();
    const final = await flushing;

    expect(calls).toEqual(['a', 'abcd']);
    expect(final).toMatchObject({
      revision: 1,
      rawHistory: 'abcd',
      formattedText: 'abcd',
      quality: 'formatted',
    });
    machine.close();
  });

  it('模型持续失败时只在 stop 产生显式 raw_recovery', async () => {
    const snapshots: Array<{ text: string; quality: string }> = [];
    const machine = new DraftRevisionMachine({
      system: 'system',
      boundedSystem: 'sentence-system',
      debounceMs: 0,
      format: vi.fn(async () => {
        throw new Error('model down');
      }),
      onSnapshot: (snapshot) =>
        snapshots.push({ text: snapshot.formattedText, quality: snapshot.quality }),
      onFormatFailure: vi.fn(),
    });
    machine.append('原始不能丢');
    const final = await machine.flush({ recoverRaw: true });

    expect(final).toMatchObject({
      revision: 1,
      rawHistory: '原始不能丢',
      formattedText: '原始不能丢',
      quality: 'raw_recovery',
    });
    expect(snapshots).toEqual([{ text: '原始不能丢', quality: 'raw_recovery' }]);
    machine.close();
  });

  it('清单尾轮失败时恢复完整原话，不把改口拼入旧条目', async () => {
    const original = '出门前先值机，再收拾大的行李箱，最后订车位。';
    const correction = '哦对，车位先订，行李箱换成登机箱。';
    const snapshots: string[] = [];
    const machine = new DraftRevisionMachine({
      system: 'system',
      boundedSystem: 'bounded-system',
      debounceMs: 0,
      format: async (input) => {
        if (input.finalTail) throw new Error('model timed out');
        return {
          formattedText: '- 值机\n- 收拾大的行李箱\n- 订车位',
          patch: [['insert_after', '<EOF>', '- 值机\n- 收拾大的行李箱\n- 订车位']],
          metrics,
          system: input.system,
        };
      },
      onSnapshot: (snapshot) => snapshots.push(snapshot.formattedText),
      onFormatFailure: vi.fn(),
    });
    machine.append(original);
    await vi.waitFor(() => expect(snapshots).toHaveLength(1));
    machine.append(correction);
    const final = await machine.flush({ recoverRaw: true });

    expect(final).toMatchObject({
      formattedText: original + correction,
      rawHistory: original + correction,
      acceptedRawChars: (original + correction).length,
      revision: 2,
      quality: 'raw_recovery',
    });
    expect(snapshots).toHaveLength(2);
    machine.close();
  });

  it('持续失败后按指数增长门槛合并新 raw，stop 仍立即排空', async () => {
    const calls: string[] = [];
    const onFormatFailure = vi.fn();
    const format = vi.fn(async (input: { newRaw: string }) => {
      calls.push(input.newRaw);
      throw new Error('model down');
    });
    const machine = new DraftRevisionMachine({
      system: 'system',
      boundedSystem: 'sentence-system',
      debounceMs: 0,
      format,
      onSnapshot: vi.fn(),
      onFormatFailure,
    });

    machine.append('a');
    await vi.waitFor(() => expect(onFormatFailure).toHaveBeenCalledTimes(1));

    expect(calls).toEqual(['a']);
    machine.append('b'.repeat(47));

    expect(calls).toEqual(['a']);
    machine.append('c');
    await vi.waitFor(() => expect(onFormatFailure).toHaveBeenCalledTimes(2));

    expect(calls).toHaveLength(2);
    expect(calls[1]).toHaveLength(49);
    machine.append('d'.repeat(95));

    expect(calls).toHaveLength(2);

    const final = await machine.flush({ recoverRaw: true });

    expect(calls).toHaveLength(3);
    expect(calls[2]).toHaveLength(144);
    expect(final).toMatchObject({
      rawHistory: `a${'b'.repeat(47)}c${'d'.repeat(95)}`,
      quality: 'raw_recovery',
    });
    machine.close();
  });
});

it.each(['success', 'failure'] as const)(
  'stop 保留在途原文且不等待旧请求，迟到 %s 不改写最终状态',
  async (outcome) => {
    let finishOld!: () => void;
    const oldGate = new Promise<void>((resolve) => {
      finishOld = resolve;
    });
    const inputs: Parameters<ConstructorParameters<typeof DraftRevisionMachine>[0]['format']>[0][] =
      [];
    const snapshots = vi.fn();
    const failures = vi.fn();
    const machine = new DraftRevisionMachine({
      system: '',
      boundedSystem: '',
      debounceMs: 0,
      format: async (input) => {
        inputs.push(input);
        if (input.newRaw === '中间') {
          await oldGate;
          if (outcome === 'failure') throw new Error('late failure');
        }
        return {
          formattedText: input.formattedSnapshot + input.newRaw,
          patch: [],
          metrics,
          system: '',
        };
      },
      onSnapshot: snapshots,
      onFormatFailure: failures,
    });
    machine.append('开头');
    await vi.waitFor(() => expect(snapshots).toHaveBeenCalledTimes(1));
    machine.append('中间');
    await vi.waitFor(() => expect(inputs).toHaveLength(2));
    machine.append('结尾');
    const final = await machine.flush({ recoverRaw: true });

    expect(inputs[1]?.signal?.aborted).toBe(true);
    expect(inputs[2]).toMatchObject({
      rawHistory: '开头',
      formattedSnapshot: '开头',
      newRaw: '中间结尾',
      tier: 'full',
      finalTail: true,
    });
    expect(final).toMatchObject({
      rawHistory: '开头中间结尾',
      formattedText: '开头中间结尾',
      revision: 2,
      acceptedRawChars: 6,
    });
    finishOld();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(machine.current()).toEqual(final);
    expect(machine.pendingRawChars()).toBe(0);
    expect(snapshots).toHaveBeenCalledTimes(2);
    expect(failures).not.toHaveBeenCalled();
    machine.close();
  },
);

it('stop 无新增尾批也保留在途原文，最终整理失败恢复完整原话', async () => {
  let finishOld!: () => void;
  const gate = new Promise<void>((resolve) => {
    finishOld = resolve;
  });
  const inputs: string[] = [];
  const machine = new DraftRevisionMachine({
    system: '',
    boundedSystem: '',
    debounceMs: 0,
    format: async (input) => {
      inputs.push(input.newRaw);
      if (input.newRaw === '前文')
        return { formattedText: '前文。', patch: [], metrics, system: '' };
      if (input.finalTail) throw new Error('final failed');
      await gate;
      throw new Error('late failure');
    },
    onSnapshot: vi.fn(),
    onFormatFailure: vi.fn(),
  });
  machine.append('前文');
  await vi.waitFor(() => expect(machine.current().revision).toBe(1));
  machine.append('后文');
  await vi.waitFor(() => expect(inputs).toHaveLength(2));
  const final = await machine.flush({ recoverRaw: true });

  expect(final).toMatchObject({
    rawHistory: '前文后文',
    formattedText: '前文后文',
    acceptedRawChars: 4,
    quality: 'raw_recovery',
    revision: 2,
  });
  finishOld();
  await new Promise((resolve) => setTimeout(resolve, 0));

  expect(machine.current()).toEqual(final);
  expect(machine.pendingRawChars()).toBe(0);
  machine.close();
});

it.each(['success', 'failure'] as const)(
  '旧轮 %s 先于最终轮完成时，不清理最终轮或重复原文',
  async (outcome) => {
    let finishOld!: () => void;
    let finishFinal!: () => void;
    const oldGate = new Promise<void>((resolve) => {
      finishOld = resolve;
    });
    const finalGate = new Promise<void>((resolve) => {
      finishFinal = resolve;
    });
    const calls: string[] = [];
    const snapshots = vi.fn();
    const failures = vi.fn();
    const machine = new DraftRevisionMachine({
      system: '',
      boundedSystem: '',
      debounceMs: 0,
      format: async (input) => {
        calls.push(input.newRaw);
        if (input.finalTail) await finalGate;
        else {
          await oldGate;
          if (outcome === 'failure') throw new Error('old failed');
        }
        return {
          formattedText: input.formattedSnapshot + input.newRaw,
          patch: [],
          metrics,
          system: '',
        };
      },
      onSnapshot: snapshots,
      onFormatFailure: failures,
    });
    machine.append('a');
    await vi.waitFor(() => expect(calls).toEqual(['a']));
    machine.append('b');
    const final = machine.flush({ recoverRaw: true });
    await vi.waitFor(() => expect(calls).toEqual(['a', 'ab']));
    finishOld();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(snapshots).not.toHaveBeenCalled();
    expect(failures).not.toHaveBeenCalled();
    expect(machine.pendingRawChars()).toBe(0);
    finishFinal();

    expect(await final).toMatchObject({ rawHistory: 'ab', formattedText: 'ab', revision: 1 });
    expect(snapshots).toHaveBeenCalledTimes(1);
    machine.close();
  },
);
