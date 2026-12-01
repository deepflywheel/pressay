import { describe, expect, it } from 'vitest';

import {
  applyExactTextPatch,
  parseExactTextPatch,
  parseBoundedPatchOutput,
  PatchRejectedError,
} from '../../src/modules/speech-runs/exact-text-patch.js';

describe('Exact-Text Anchored Patch', () => {
  it.each([
    ['delete', '正文', 'x'],
    ['replace', '正文', ''],
    ['insert_before', '正文', ''],
    ['insert_after', '正文', ''],
    ['insert_after', '<BOF>', 'x'],
    ['replace', '<EOF>', 'x'],
    ['delete', '<BOF>', ''],
  ] as const)(
    '仍以 invalid_content 拒绝操作内容或边界错配：%s %s %s',
    (operation, target, content) => {
      expect(() => applyExactTextPatch('正文', [[operation, target, content]])).toThrowError(
        expect.objectContaining({ code: 'invalid_content' }),
      );
    },
  );
  it('支持空文档启动、增加、删除与修改', () => {
    expect(applyExactTextPatch('', [['insert_after', '<EOF>', '我们周三发布。']]).text).toBe(
      '我们周三发布。',
    );
    const base = '开头。我们周三发布。废话。结尾。';
    const applied = applyExactTextPatch(base, [
      ['insert_after', '开头。', '背景。'],
      ['replace', '我们周三发布。', '我们周四发布。'],
      ['delete', '废话。', ''],
      ['insert_before', '结尾。', '验收。'],
    ]);

    expect(applied.text).toBe('开头。背景。我们周四发布。验收。结尾。');
  });

  it('严格拒绝围栏、对象包装、非法内容与空 Patch 以外的形状', () => {
    expect(parseExactTextPatch('[]')).toEqual([]);
    expect(parseExactTextPatch('["replace","甲","乙"]')).toEqual([['replace', '甲', '乙']]);
    expect(parseExactTextPatch('[[' + '"replace","甲","乙"],["insert_after","丙","丁"]]')).toEqual([
      ['replace', '甲', '乙'],
      ['insert_after', '丙', '丁'],
    ]);
    for (const output of ['```json\n[]\n```', '{"edits":[]}', 'not json']) {
      expect(() => parseExactTextPatch(output)).toThrow(PatchRejectedError);
    }

    expect(() => applyExactTextPatch('正文', [['delete', '正文', 'x']])).toThrowError(
      expect.objectContaining({ code: 'invalid_content' }),
    );
  });

  it('目标必须存在且唯一，绝不模糊匹配', () => {
    expect(() => applyExactTextPatch('一二三', [['replace', '二四', '五']])).toThrowError(
      expect.objectContaining({ code: 'missing_target' }),
    );
    expect(() => applyExactTextPatch('重复、重复', [['replace', '重复', '唯一']])).toThrowError(
      expect.objectContaining({ code: 'ambiguous_target' }),
    );
  });

  it('整批编辑原子应用，目标或插入点重叠必须整批拒绝', () => {
    const base = '甲乙丙丁';

    expect(() =>
      applyExactTextPatch(base, [
        ['replace', '乙丙', '戊'],
        ['insert_after', '乙', '己'],
      ]),
    ).toThrowError(expect.objectContaining({ code: 'overlapping_edits' }));
    expect(base).toBe('甲乙丙丁');
  });

  it('保留锚点是确定 BOF/EOF，空锚点与错配操作被拒绝', () => {
    expect(applyExactTextPatch('甲', [['insert_after', '<EOF>', '乙']]).text).toBe('甲乙');
    expect(applyExactTextPatch('甲', [['insert_before', '<BOF>', '乙']]).text).toBe('乙甲');
    expect(() => applyExactTextPatch('甲', [['replace', '', '乙']])).toThrowError(
      expect.objectContaining({ code: 'missing_target' }),
    );
    expect(() => applyExactTextPatch('甲', [['insert_before', '<EOF>', '乙']])).toThrowError(
      expect.objectContaining({ code: 'invalid_content' }),
    );
    expect(() => applyExactTextPatch('', [['insert_after', '<EOF>', '12345']], 4)).toThrowError(
      expect.objectContaining({ code: 'result_too_large' }),
    );
  });

  it('有限上下文轮输出解析：need_full_context 单项、包裹或混入批次都判定为升级', () => {
    expect(parseBoundedPatchOutput('["need_full_context","改前文日期",""]')).toEqual({
      kind: 'escalate',
      reason: '改前文日期',
    });
    expect(parseBoundedPatchOutput('[["need_full_context","改前文日期",""]]')).toEqual({
      kind: 'escalate',
      reason: '改前文日期',
    });
    expect(
      parseBoundedPatchOutput(
        '[["insert_after","<EOF>","新句。"],["need_full_context","还要改开头",""]]',
      ),
    ).toEqual({ kind: 'escalate', reason: '还要改开头' });
    expect(parseBoundedPatchOutput('["replace","甲","乙"]')).toEqual({
      kind: 'patch',
      patch: [['replace', '甲', '乙']],
    });
    expect(parseBoundedPatchOutput('[]')).toEqual({ kind: 'patch', patch: [] });
    expect(() => parseBoundedPatchOutput('not json')).toThrow(PatchRejectedError);
  });

  it('有限上下文轮锚点消歧：尾窗内唯一按尾窗定位，候选片段内唯一按片段定位', () => {
    const base = '目标句。填充甲。填充乙。目标句。结尾。';
    // Tail window overlay appears for the second time: replace at the tail window position.
    const tailResolved = applyExactTextPatch(base, [['replace', '目标句。', '新句。']], 100_000, {
      tailStart: 8,
      candidates: [],
    });

    expect(tailResolved.text).toBe('目标句。填充甲。填充乙。新句。结尾。');
    // The target outside the tail window is located by a unique candidate segment.
    const candidateResolved = applyExactTextPatch(
      base,
      [['replace', '目标句。', '新句。']],
      100_000,
      { tailStart: base.length, candidates: ['目标句。填充甲。'] },
    );

    expect(candidateResolved.text).toBe('新句。填充甲。填充乙。目标句。结尾。');
    // Both paths cannot be uniquely determined: still ambiguous_target.
    expect(() =>
      applyExactTextPatch(base, [['replace', '目标句。', '新句。']], 100_000, {
        tailStart: 0,
        candidates: [],
      }),
    ).toThrowError(expect.objectContaining({ code: 'ambiguous_target' }));
  });
});
