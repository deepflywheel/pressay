import { describe, expect, it } from 'vitest';

import {
  ANCHOR_CHARS,
  DictationUndo,
  breakScale,
  landed,
  unscaled,
} from '../../harmony/entry/src/main/ets/ime/DictationUndo';

function recorded(text = '你好世界', removed = ''): DictationUndo {
  const undo = new DictationUndo();
  undo.recorded(text, removed);
  return undo;
}

describe('最近一次语音写入的撤销与重做（鸿蒙，与 Android PressayDictationUndo 同语义）', () => {
  it('没有口述时没有撤销键', () => {
    const undo = new DictationUndo();
    expect(undo.edit).toBeNull();
    expect(undo.undo('任何文字', false)).toBeNull();
    expect(undo.clear()).toBe(false);
  });

  it('撤销后可重做，重做后可再撤销', () => {
    const undo = recorded();
    expect(undo.edit).toBe('undo');
    expect(undo.undo('前文。你好世界', false)).toEqual({ delete: 4, write: '' });
    expect(undo.edit).toBe('redo');
    expect(undo.redo('前文。', false)).toEqual({ delete: 0, write: '你好世界' });
    expect(undo.edit).toBe('undo');
    expect(undo.undo('前文。你好世界', false)).toEqual({ delete: 4, write: '' });
  });

  it('指令改写后撤销放回原文，重做再写回结果', () => {
    const undo = recorded('Meet at nine.', '九点集合。');
    expect(undo.undo('前文\nMeet at nine.', false)).toEqual({
      delete: 'Meet at nine.'.length,
      write: '九点集合。',
    });
    expect(undo.redo('前文\n九点集合。', false)).toEqual({
      delete: '九点集合。'.length,
      write: 'Meet at nine.',
    });
    expect(undo.edit).toBe('undo');
  });

  it('指令改写撤销后原文被改动则不重做', () => {
    const undo = recorded('Meet at nine.', '九点集合。');
    undo.undo('前文\nMeet at nine.', false);
    expect(undo.redo('前文\n九点集合！', false)).toBeNull();
    expect(undo.edit).toBeNull();
  });

  it('按 UTF-16 长度删除表情', () => {
    expect(recorded('好👍').undo('好👍', false)).toEqual({ delete: 3, write: '' });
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

  it('长文只比对光标前有限窗口', () => {
    const prefix = '字'.repeat(5000);
    const undo = recorded();
    // Room for the whitespace a host adds, on top of the text and the anchor.
    expect(undo.undoWindow()).toBe(4 * 4 + 1024 + ANCHOR_CHARS);
    expect(undo.undo((prefix + '你好世界').slice(-undo.undoWindow()), false)).toEqual({
      delete: 4,
      write: '',
    });
    expect(undo.redoWindow()).toBe(1024 + ANCHOR_CHARS);
    expect(undo.redo(prefix.slice(-undo.redoWindow()), false)).toEqual({
      delete: 0,
      write: '你好世界',
    });
  });

  it('宿主改写了换行仍可撤销，按宿主实际长度删除', () => {
    const undo = recorded('第一段。\n\n第二段。', '原文');
    expect(undo.undo('前文。\n第一段。\n\n\n\n第二段。', false)).toEqual({
      delete: '第一段。\n\n\n\n第二段。'.length,
      write: '原文',
    });
    expect(undo.edit).toBe('redo');
  });

  it('宿主把换行换成别的空白或零宽字符仍可撤销', () => {
    const host = `第一段。\r\n${String.fromCharCode(0x200b)}第二段。`;
    expect(recorded('第一段。\n第二段。').undo(host, false)).toEqual({
      delete: host.length,
      write: '',
    });
  });

  it('宿主读回的换行成倍时，放回的原文按倍数还原换行，重做照常', () => {
    const material = '一。\n\n\n\n二。\n\n\n\n三。';
    const undo = recorded('One.\n\nTwo.\n\nThree.', material);
    const host = 'One.\n\n\n\nTwo.\n\n\n\nThree.';
    expect(undo.undo(host, false)).toEqual({ delete: host.length, write: '一。\n\n二。\n\n三。' });
    expect(undo.redo(material, false)).toEqual({
      delete: material.length,
      write: 'One.\n\nTwo.\n\nThree.',
    });
  });

  it('换行倍数不一致或写入没有换行时原样放回原文', () => {
    expect(breakScale('a\n\nb\n\n\nc', 'a\nb\nc')).toBe(1);
    expect(breakScale('abc', 'abc')).toBe(1);
    expect(breakScale('a\n\nb\n\n\n\nc', 'a\nb\n\nc')).toBe(2);
    expect(unscaled('a\n\nb\n\n\nc', 2)).toBe('a\nb\n\n\nc');
    expect(recorded('Meet at nine.', '九点\n\n集合。').undo('Meet at nine.', false)).toEqual({
      delete: 'Meet at nine.'.length,
      write: '九点\n\n集合。',
    });
  });

  it('文字不同、或写入以文字结尾而光标前多出空白时不撤销', () => {
    expect(recorded('第一段。\n\n第二段。').undo('第一段。\n\n第三段。', false)).toBeNull();
    expect(recorded().undo('你好世界\n', false)).toBeNull();
  });

  it('写入带首尾空白时连同宿主留下的空白一起删，但不多删前文的空白', () => {
    expect(recorded(' hello ').undo('word  hello ', false)).toEqual({
      delete: ' hello '.length,
      write: '',
    });
    expect(recorded(' hello').undo('wordhello', false)).toEqual({
      delete: 'hello'.length,
      write: '',
    });
    expect(landed('前文\n', '\n')).toBe(1);
    expect(landed('前文 ', '\n')).toBeNull();
  });

  it('新口述替换旧口述，空结果不产生撤销', () => {
    const undo = recorded('第一段');
    undo.recorded('第二段');
    expect(undo.undo('第一段', false)).toBeNull();
    undo.recorded('');
    expect(undo.edit).toBeNull();
  });
});
