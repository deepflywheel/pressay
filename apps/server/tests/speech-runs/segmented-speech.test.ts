import { describe, expect, it, vi } from 'vitest';
import { parseSegment } from '../../src/modules/speech-runs/segmented-output.js';
import { selectPriorityResult } from '../../src/modules/speech-runs/priority-race.js';
import { SegmentedDraftMachine } from '../../src/modules/speech-runs/segmented-draft-machine.js';
import type { DraftRevisionResult } from '../../src/modules/speech-runs/draft-engine.js';
import type { DraftFormatInput } from '../../src/modules/speech-runs/draft-revision-machine.js';

function pending<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function revision(formattedText: string, rest = ''): DraftRevisionResult {
  return { formattedText, rest, system: '', patch: [], metrics: { modelMs: 0, attempts: 1 } };
}

describe('分段语音整理', () => {
  it('只接受原文后缀，末段不能保留 rest', () => {
    const output = JSON.stringify({ rest: '下次', edits: [], text: '这次。' });

    expect(parseSegment(output, '', '这次下次', false).rest).toBe('下次');
    expect(() => parseSegment(output, '', '这次下次', true)).toThrow('末段必须为空');
    expect(() => parseSegment(output, '', '下次这次', false)).toThrow('原文后缀');
  });

  it.each([
    ['小明', '晓明'],
    ['小林', '晓林'],
    ['王小晓', '王晓晓'],
    ['李小曉', '李曉曉'],
  ])('逐处定位并纠正 %s 的指定汉字', (before, after) => {
    const result = parseSegment(
      JSON.stringify({
        rest: '',
        text: '',
        edits: [
          ['replace', `${before}和张三`, `${after}和张三`],
          ['replace', `${before}借了书`, `${after}借了书`],
        ],
      }),
      `${before}和张三去图书馆。${before}借了书。`,
      '名字要改一个字',
      true,
    );

    expect(result.formattedText).toBe(`${after}和张三去图书馆。${after}借了书。`);
  });

  it('跨段纠正只修改锚点内的姓名', () => {
    const parsed = parseSegment(
      JSON.stringify({
        rest: '',
        edits: [['replace', '小明和王小明都到了', '晓明和王小明都到了']],
        text: '',
      }),
      '小明和王小明都到了。王小明还带了书。',
      '小明的小是破晓的晓',
      true,
    );

    expect(parsed.formattedText).toBe('晓明和王小明都到了。王小明还带了书。');
  });

  it('同段姓名纠正只修改本段指定的人', () => {
    const parsed = parseSegment(
      JSON.stringify({
        rest: '',
        edits: [],
        text: '你好晓明。',
      }),
      '老同学小明到得很早。',
      '你好小明，小明的小是晓得的晓',
      true,
    );

    expect(parsed.formattedText).toBe('老同学小明到得很早。你好晓明。');
  });

  it.each(['小明', '小明来了', '。小明来了。'])('拒绝不唯一的姓名替换锚点 %s', (anchor) => {
    const output = JSON.stringify({
      rest: '',
      edits: [['replace', anchor, anchor.replace('小明', '晓明')]],
      text: '',
    });

    expect(() =>
      parseSegment(output, '王小明来了。小明来了。小明来了。', '小明的小是晓得的晓', true),
    ).toThrow('target 在当前快照中不唯一');
  });

  it('翻译用普通编辑纠正前文，待续尾部保留源语言', () => {
    const output = JSON.stringify({
      rest: '移动版如果',
      edits: [['replace', 'Chen Xing arrived.', 'Chen Hsing arrived.']],
      text: ' He brought a book.',
    });
    const parsed = parseSegment(
      output,
      'Chen Xing arrived.',
      '纠正之前的名字，他带了书。移动版如果',
      false,
    );

    expect(parsed.formattedText).toBe('Chen Hsing arrived. He brought a book.');
    expect(parsed.rest).toBe('移动版如果');
  });

  it('分段编辑拒绝三元组之外的格式', () => {
    const output = JSON.stringify({
      rest: '',
      edits: [['replace', 'text', '陈星先到了', '陈星', '星→兴']],
      text: 'Chen Xing arrived first.',
    });

    expect(() => parseSegment(output, '', '陈星先到了。星是兴旺的兴。', true)).toThrow(
      expect.objectContaining({ code: 'invalid_shape' }),
    );
  });

  it('高优先级待定时保留候选，优先等待到期后选已有最高优先级结果', async () => {
    const terra = pending<string>();
    const soft = new AbortController();
    const hard = new AbortController();
    const selection = selectPriorityResult(
      [terra.promise, Promise.resolve('sonnet'), Promise.resolve('qwen')],
      soft.signal,
      hard.signal,
    );
    await Promise.resolve();
    soft.abort();

    await expect(selection).resolves.toEqual({ result: 'sonnet', index: 1 });
  });

  it('硬超时独立于供应商是否响应取消', async () => {
    const hard = new AbortController();
    const selection = selectPriorityResult(
      [new Promise(() => {})],
      new AbortController().signal,
      hard.signal,
    );
    hard.abort(new DOMException('timeout', 'TimeoutError'));

    await expect(selection).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('窗口已过时采纳首个合格结果，主动取消不交付候选', async () => {
    const first = pending<string>();
    const expired = AbortSignal.abort();
    const hard = new AbortController();
    const cancelled = new AbortController();
    const selected = selectPriorityResult(
      [new Promise(() => {}), first.promise],
      expired,
      hard.signal,
    );
    first.resolve('sonnet');

    await expect(selected).resolves.toEqual({ result: 'sonnet', index: 1 });

    const abandoned = selectPriorityResult(
      [new Promise(() => {}), Promise.resolve('sonnet')],
      new AbortController().signal,
      hard.signal,
      cancelled.signal,
    );
    cancelled.abort(new Error('已取消'));

    await expect(abandoned).rejects.toThrow('已取消');
  });

  it('普通段抄回的尾部随下一段送出，但不重复计算触发时长', async () => {
    const format = vi.fn(async (input: DraftFormatInput) =>
      input.newRaw === '首句尾巴' ? revision('首句。', '尾巴') : revision('首句。尾巴接续。'),
    );
    const snapshot = vi.fn();
    const machine = new SegmentedDraftMachine({
      format,
      onSnapshot: snapshot,
      onFormatFailure: vi.fn(),
      system: '',
      boundedSystem: '',
      debounceMs: 0,
    });
    machine.append('首句尾巴', 30_000);
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalledOnce());

    expect(machine.current().acceptedRawChars).toBe(2);
    machine.append('接', 20_000);

    expect(format).toHaveBeenCalledOnce();
    machine.append('续', 10_000);
    await vi.waitFor(() => expect(snapshot).toHaveBeenCalledTimes(2));

    expect(format.mock.calls[1]![0].newRaw).toBe('尾巴接续');
    expect(machine.current().acceptedRawChars).toBe(6);
    machine.close();
  });

  it('累计到 30 秒才调用，末段原子接管并丢弃迟到的普通段结果', async () => {
    const ordinary = pending<DraftRevisionResult>();
    const format = vi.fn((input: DraftFormatInput) =>
      input.finalTail ? Promise.resolve(revision('末段')) : ordinary.promise,
    );
    const onSnapshot = vi.fn();
    const machine = new SegmentedDraftMachine(
      {
        format,
        onSnapshot,
        onFormatFailure: vi.fn(),
        system: '',
        boundedSystem: '',
        debounceMs: 0,
      },
      { formattedText: '前文', acceptedRawChars: 10 },
    );
    machine.append('甲', 29_999);

    expect(format).not.toHaveBeenCalled();
    machine.append('乙丙', 3);

    expect(format.mock.calls[0]![0].newRaw).toBe('甲乙丙');
    machine.stopRecording();
    machine.append('丁', 31_000);

    expect(format).toHaveBeenCalledTimes(1);
    machine.seal();

    expect(format.mock.calls[0]![0].signal?.aborted).toBe(true);

    const final = await machine.flush({ recoverRaw: true });

    expect(format.mock.calls[1]![0]).toMatchObject({
      newRaw: '甲乙丙丁',
      formattedSnapshot: '前文',
    });
    expect(final).toMatchObject({ acceptedRawChars: 14, formattedText: '末段' });
    ordinary.resolve(revision('迟到'));
    await Promise.resolve();

    expect(machine.current()).toEqual(final);
    expect(onSnapshot).not.toHaveBeenCalled();
  });

  it('模型失败时保留已确认前文与按序拼接的未整理原文', async () => {
    const format = vi.fn(async () => {
      throw new Error('timeout');
    });
    const machine = new SegmentedDraftMachine(
      {
        format,
        onSnapshot: vi.fn(),
        onFormatFailure: vi.fn(),
        system: '',
        boundedSystem: '',
        debounceMs: 0,
      },
      { formattedText: '前文。', acceptedRawChars: 2 },
    );
    machine.append('原文', 10);

    await expect(machine.flush({ recoverRaw: true })).resolves.toMatchObject({
      formattedText: '前文。原文',
      acceptedRawChars: 4,
      quality: 'raw_recovery',
    });
  });
});
