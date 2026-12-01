import { describe, expect, it, vi } from 'vitest';
import type { EncryptedContext } from '@pressay/contracts';
import { HISTORY_ENTRY_SCHEMA, protectHistoryContext } from './history.js';

const row = {
  id: 'context-test',
  status: 'closed',
  text: '成果',
  appName: null,
  detectedLanguage: null,
  durationMs: 100,
  wordCount: 2,
  createdAt: '2026-11-23T00:00:00.000Z',
};
const envelope: EncryptedContext = {
  _encrypted: true,
  _v: 1,
  _type: 'json',
  _key: 'k'.repeat(512),
  _data: 'd'.repeat(24),
};

describe('写历史时保护口述上下文', () => {
  it.each([undefined, null])('缺失或 NULL 上下文不调用加密：%s', (context) => {
    const entry = HISTORY_ENTRY_SCHEMA.parse({ ...row, context });
    const seal = vi.fn(() => envelope);

    expect(protectHistoryContext(entry, seal)).toBe(entry);
    expect(seal).not.toHaveBeenCalled();
  });

  it('已有密文原样保留，不重复加密', () => {
    const entry = HISTORY_ENTRY_SCHEMA.parse({ ...row, context: envelope });
    const seal = vi.fn(() => null);

    expect(protectHistoryContext(entry, seal)).toEqual(entry);
    expect(seal).not.toHaveBeenCalled();
  });

  it('合法旧明文加密后替换，正文与未知字段保全', () => {
    const context = {
      appId: 'test.editor',
      input: { before: '前文', selected: '选区' },
      visibleText: '屏幕内容',
    };
    const entry = HISTORY_ENTRY_SCHEMA.parse({ ...row, context, future: { keep: true } });
    const seal = vi.fn(() => envelope);

    expect(protectHistoryContext(entry, seal)).toEqual({ ...entry, context: envelope });
    expect(seal).toHaveBeenCalledExactlyOnceWith(context);
    expect(entry.context).toEqual(context);
  });

  it('加密失败保留 NULL，成果与附属字段继续保存', () => {
    const entry = HISTORY_ENTRY_SCHEMA.parse({ ...row, context: { visibleText: '不应明文落盘' } });

    expect(protectHistoryContext(entry, () => null)).toEqual({ ...entry, context: null });
  });

  it.each([{ visibleText: 'x'.repeat(10_001) }, { future: '旧版未知上下文字段' }])(
    '无法按发送契约解析的明文不交给加密器',
    (context) => {
      const entry = HISTORY_ENTRY_SCHEMA.parse({ ...row, context });
      const seal = vi.fn(() => envelope);

      expect(protectHistoryContext(entry, seal)).toEqual({ ...entry, context: null });
      expect(seal).not.toHaveBeenCalled();
    },
  );
});
