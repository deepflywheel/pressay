import { describe, expect, it } from 'vitest';

import { HISTORY_ENTRY_SCHEMA } from '@pressay/local-storage';

/**
 * Readable entry for historical entries.
 *
 * Desktop direct sharing `HISTORY_ENTRY_SCHEMA`: The result text is required, and the mode and local instructions details are optional.
 * No old format folding; bad details not lost, unknown fields not cleared in whole lines.
 */

const ROW = {
  id: 'run-1',
  status: 'inserted',
  text: '最终交付的文字',
  appName: 'Notion',
  detectedLanguage: 'zh-CN',
  durationMs: 1_000,
  wordCount: 4,
  createdAt: '2026-08-17T10:00:00.000Z',
};

describe('历史条目', () => {
  it('已有标准格式的历史记录保留原字段和值', () => {
    expect(HISTORY_ENTRY_SCHEMA.parse(ROW)).toEqual(ROW);
  });

  it('未知字段不让整行判为损坏', () => {
    // Users may reinstall the old version and then upgrade back. The fields in the row will be filled with the updated version.
    const parsed = HISTORY_ENTRY_SCHEMA.safeParse({
      ...ROW,
      somethingFromTheFuture: { nested: true },
    });

    expect(parsed.success).toBe(true);
  });

  it('交付路径不是字段：去向只有直写，带旧字段的行照常读入但不据此分档', () => {
    const parsed = HISTORY_ENTRY_SCHEMA.parse({ ...ROW, destination: 'composer' });

    expect(Object.keys(parsed)).not.toContain('status-by-destination');
    expect(parsed.status).toBe('inserted');
  });

  it('正文必填，旧版本的过程字段不再是读入口', () => {
    const { text: _text, ...withoutText } = ROW;

    expect(
      HISTORY_ENTRY_SCHEMA.safeParse({ ...withoutText, transcript: '原始', refinedText: '成稿' })
        .success,
    ).toBe(false);
  });

  it('出口状态只认四个出口；清空不是出口，不产生历史行', () => {
    for (const status of ['inserted', 'copied', 'closed', 'failed']) {
      expect(HISTORY_ENTRY_SCHEMA.safeParse({ ...ROW, status }).success).toBe(true);
    }
    for (const status of ['cleared', 'completed', 'archived', 'cancelled']) {
      expect(HISTORY_ENTRY_SCHEMA.safeParse({ ...ROW, status }).success).toBe(false);
    }
  });
});

describe('pressay-rf-2026-09-15 指令历史详情', () => {
  it('旧记录保持可读且不推断模式，新记录在本机保留完整指令过程', () => {
    expect(HISTORY_ENTRY_SCHEMA.parse(ROW).mode).toBeUndefined();
    const command = { original: '会议改到四点。', instruction: '翻译成英文' };

    expect(HISTORY_ENTRY_SCHEMA.parse({ ...ROW, mode: 'command', command })).toMatchObject({
      text: ROW.text,
      mode: 'command',
      command,
    });
  });
  it('坏详情或未来模式不丢失结果', () => {
    const parsed = HISTORY_ENTRY_SCHEMA.parse({ ...ROW, mode: 'future', command: { original: 2 } });

    expect(parsed.text).toBe(ROW.text);
    expect(parsed.mode).toBeUndefined();
    expect(parsed.command).toBeUndefined();
  });
});
