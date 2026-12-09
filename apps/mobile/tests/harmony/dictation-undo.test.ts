import { describe, expect, it } from 'vitest';

import { ANCHOR_CHARS, DictationUndo } from '../../harmony/entry/src/main/ets/ime/DictationUndo';

function recorded(text = '你好世界'): DictationUndo {
  const undo = new DictationUndo();
  undo.recorded(text);
  return undo;
}

describe('最近一次口述的撤销与重做（鸿蒙，与 Android PressayDictationUndo 同语义）', () => {
  it('没有口述时没有撤销键', () => {
    const undo = new DictationUndo();
    expect(undo.edit).toBeNull();
    expect(undo.undo('任何文字', false)).toBeNull();
    expect(undo.clear()).toBe(false);
  });

  it('撤销后可重做，重做后可再撤销', () => {
    const undo = recorded();
    expect(undo.edit).toBe('undo');
    expect(undo.undo('前文。你好世界', false)).toBe(4);
    expect(undo.edit).toBe('redo');
    expect(undo.redo('前文。', false)).toBe('你好世界');
    expect(undo.edit).toBe('undo');
    expect(undo.undo('前文。你好世界', false)).toBe(4);
  });

  it('按 UTF-16 长度删除表情', () => {
    expect(recorded('好👍').undo('好👍', false)).toBe(3);
  });

  it('光标前不是那次写入的文字、有选区或读不到时都不动宿主并收起按键', () => {
    for (const [before, selection] of [
      ['你好世界！', false],
      ['你好世界', true],
      [null, false],
    ] as const) {
      const undo = recorded();
      expect(undo.undo(before, selection)).toBeNull();
      expect(undo.edit).toBeNull();
    }
  });

  it('撤销后宿主被改动或光标移走则不重做', () => {
    const changed = recorded();
    changed.undo('前文。你好世界', false);
    expect(changed.redo('前文。改了', false)).toBeNull();
    expect(changed.edit).toBeNull();

    const moved = recorded();
    moved.undo('你好世界', false);
    expect(moved.redo('别处', false)).toBeNull();
  });

  it('长文只比对光标前固定窗口', () => {
    const prefix = '字'.repeat(200);
    const undo = recorded();
    expect(undo.undoWindow()).toBe(ANCHOR_CHARS + 4);
    expect(undo.undo((prefix + '你好世界').slice(-undo.undoWindow()), false)).toBe(4);
    expect(undo.redo(prefix.slice(-ANCHOR_CHARS), false)).toBe('你好世界');
  });

  it('新口述替换旧口述，空结果不产生撤销', () => {
    const undo = recorded('第一段');
    undo.recorded('第二段');
    expect(undo.undo('第一段', false)).toBeNull();
    undo.recorded('');
    expect(undo.edit).toBeNull();
  });
});
