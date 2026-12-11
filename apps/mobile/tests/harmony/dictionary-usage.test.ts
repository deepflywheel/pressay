import { describe, expect, it } from 'vitest';

// The storage line schema is not part of the package entry point.
import { DICTIONARY_USED_LINE_SCHEMA } from '../../../../packages/local-storage/src/dictionary-log';

import {
  countDictionaryHits,
  DictionaryUsage,
} from '../../harmony/entry/src/main/ets/ime/ImeDictionaryUsage';

const USED_AT = '2026-09-04T08:00:10.000Z';

describe('送达任务的词表使用统计（鸿蒙，与 Android PressayDictionaryUsage 同语义）', () => {
  it('中文词条在送达文本中出现时按字边界计入每次命中', () => {
    expect(countDictionaryHits('深度飞轮的飞轮转起来了。', ['飞轮', '深度飞轮'])).toEqual(
      new Map([
        ['飞轮', 2],
        ['深度飞轮', 1],
      ]),
    );
  });

  it('拉丁词条只出现在更长单词内部时不计命中且忽略大小写', () => {
    expect(
      countDictionaryHits('Pressay works. Pressays do not, deep flywheel!', [
        'Pressay',
        'Deep Flywheel',
        'press',
      ]),
    ).toEqual(
      new Map([
        ['Pressay', 1],
        ['Deep Flywheel', 1],
      ]),
    );
  });

  it('全角拉丁、假名、带变音符号的词条与首尾空白词条按共享回退规则计数', () => {
    // Same expectations as contracts `countDictionaryHitsWithoutSegmenter` (dictionary.test.ts) on these inputs.
    expect(
      countDictionaryHits('今天用Ｐｒｅｓｓａｙ写了飞轮周报', ['Pressay', '飞轮', ' 周报 ']),
    ).toEqual(
      new Map([
        ['Pressay', 1],
        ['飞轮', 1],
        [' 周报 ', 1],
      ]),
    );
    expect(
      countDictionaryHits('カタカナとひらがなのテスト', ['カタカナ', 'ひらがな', 'テスト']),
    ).toEqual(
      new Map([
        ['カタカナ', 1],
        ['ひらがな', 1],
        ['テスト', 1],
      ]),
    );
    expect(countDictionaryHits('café naïve café', ['café', 'naïve', 'caf'])).toEqual(
      new Map([
        ['café', 2],
        ['naïve', 1],
      ]),
    );
    expect(countDictionaryHits('', ['飞轮']).size).toBe(0);
    expect(countDictionaryHits('纯文本', []).size).toBe(0);
  });

  it('送达文本没有命中任何词条时不产生使用行', () => {
    const usage = new DictionaryUsage();
    expect(usage.line('run-1', '今天天气不错', ['飞轮', 'Pressay'], USED_AT)).toBeNull();
    expect(usage.line('run-1', '飞轮', [], USED_AT)).toBeNull();
    // A run without a hit is not marked as recorded: its ID stays free.
    expect(usage.line('run-1', '飞轮', ['飞轮'], USED_AT)).not.toBeNull();
  });

  it('同一任务重复送达回调时只产生一行使用记录', () => {
    const usage = new DictionaryUsage();
    expect(usage.line('run-1', '飞轮', ['飞轮'], USED_AT)).not.toBeNull();
    expect(usage.line('run-1', '飞轮飞轮', ['飞轮'], USED_AT)).toBeNull();
    expect(usage.line('run-2', '飞轮', ['飞轮'], USED_AT)).not.toBeNull();
    usage.clear();
    expect(usage.line('run-1', '飞轮', ['飞轮'], USED_AT)).not.toBeNull();
  });

  it('有命中时序列化行通过使用行结构校验且不含送达正文', () => {
    const text = 'Pressay 把深度飞轮写进了飞轮周报';
    const raw = new DictionaryUsage().line('run-42', text, ['飞轮', 'Pressay', '不存在'], USED_AT);
    expect(raw).not.toBeNull();
    expect(raw).not.toContain(text);
    expect(raw).not.toContain('\n');
    const line = JSON.parse(raw!) as unknown;
    expect(DICTIONARY_USED_LINE_SCHEMA.safeParse(line).success).toBe(true);
    expect(line).toEqual({
      op: 'use',
      id: 'run-42',
      words: [
        { word: '飞轮', count: 2 },
        { word: 'Pressay', count: 1 },
      ],
      usedAt: USED_AT,
    });
  });

  it('任务ID为空或超过64个字符时不产生使用行', () => {
    const usage = new DictionaryUsage();
    expect(usage.line('', '飞轮', ['飞轮'], USED_AT)).toBeNull();
    expect(usage.line('x'.repeat(65), '飞轮', ['飞轮'], USED_AT)).toBeNull();
    expect(usage.line('x'.repeat(64), '飞轮', ['飞轮'], USED_AT)).not.toBeNull();
  });

  it('单个词条命中超过1000次时计数截断为1000且仍通过结构校验', () => {
    const raw = new DictionaryUsage().line('run-1', '飞'.repeat(1200), ['飞'], USED_AT);
    const line = JSON.parse(raw!) as { words: { count: number }[] };
    expect(line.words[0]?.count).toBe(1000);
    expect(DICTIONARY_USED_LINE_SCHEMA.safeParse(line).success).toBe(true);
  });
});
