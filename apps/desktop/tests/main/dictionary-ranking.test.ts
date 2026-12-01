import {
  countDictionaryHits,
  rankDictionary,
  recencyBucket,
  type DictionaryEntry,
} from '@pressay/contracts';
import { describe, expect, it } from 'vitest';

const NOW = Date.parse('2026-08-17T00:00:00.000Z');
const DAY = 86_400_000;

function entry(overrides: Partial<DictionaryEntry> & { word: string }): DictionaryEntry {
  return {
    id: overrides.word,
    source: 'import',
    createdAt: new Date(NOW - 400 * DAY).toISOString(),
    modifiedAt: new Date(NOW - 400 * DAY).toISOString(),
    heardAs: [],
    frequencyUsed: 0,
    lastUsedAt: null,
    pinned: false,
    deletedAt: null,
    revision: null,
    ...overrides,
  };
}

describe('词典注入排序', () => {
  it('置顶压过一切，手动压过自动', () => {
    const ranked = rankDictionary(
      [
        entry({ word: '自动近期', lastUsedAt: new Date(NOW).toISOString() }),
        entry({ word: '手动陈旧', source: 'manual' }),
        entry({ word: '置顶陈旧', pinned: true }),
      ],
      NOW,
    );

    expect(ranked.map((item) => item.word)).toEqual(['置顶陈旧', '手动陈旧', '自动近期']);
  });

  it('同级下按最近使用分档、来源、频次依次决胜', () => {
    const ranked = rankDictionary(
      [
        entry({ word: '两周内', lastUsedAt: new Date(NOW - 3 * DAY).toISOString() }),
        entry({
          word: '一日内低频',
          lastUsedAt: new Date(NOW - 1_000).toISOString(),
          frequencyUsed: 1,
        }),
        entry({
          word: '一日内高频',
          lastUsedAt: new Date(NOW - 1_000).toISOString(),
          frequencyUsed: 9,
        }),
        entry({ word: '更早', lastUsedAt: new Date(NOW - 90 * DAY).toISOString() }),
      ],
      NOW,
    );

    expect(ranked.map((item) => item.word)).toEqual(['一日内高频', '一日内低频', '两周内', '更早']);
  });

  it('手动加入排在编辑区学到的词之前', () => {
    const stamp = new Date(NOW).toISOString();
    const ranked = rankDictionary(
      [
        entry({ word: '学到的词', source: 'import', lastUsedAt: stamp }),
        entry({ word: '手动词', source: 'manual', lastUsedAt: stamp }),
      ],
      NOW,
    );

    expect(ranked.map((item) => item.word)).toEqual(['手动词', '学到的词']);
  });

  it('从未使用过的条目退回创建时间分档', () => {
    expect(
      recencyBucket(entry({ word: '新词', createdAt: new Date(NOW).toISOString() }), NOW),
    ).toBe(0);
    expect(recencyBucket(entry({ word: '旧词' }), NOW)).toBe(2);
  });
});

describe('词典命中统计', () => {
  it('统计中文词条——这正是 \\b 正则永远做不到的事', () => {
    const hits = countDictionaryHits('深度飞轮发布了飞轮引擎，飞轮是核心。', ['飞轮', '深度飞轮']);

    expect(hits.get('飞轮')).toBe(3);
    expect(hits.get('深度飞轮')).toBe(1);
  });

  it('拉丁词条大小写不敏感且不匹配词内部', () => {
    const hits = countDictionaryHits('Pressay and pressay, but not Unpressayable.', ['Pressay']);

    expect(hits.get('Pressay')).toBe(2);
  });

  it('全半角在 NFKC 归一后视为同一个词', () => {
    const hits = countDictionaryHits('使用 Ｐｒｅｓｓａｙ 完成输入', ['Pressay']);

    expect(hits.get('Pressay')).toBe(1);
  });

  it('没命中的词条不出现在结果里', () => {
    expect(countDictionaryHits('今天天气不错', ['飞轮']).size).toBe(0);
    expect(countDictionaryHits('', ['飞轮']).size).toBe(0);
  });
});
