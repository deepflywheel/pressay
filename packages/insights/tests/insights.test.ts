import type { DisplayLocale } from '@pressay/contracts';
import { describe, expect, it } from 'vitest';

import { formatInsightCount, insightDurationParts, summarizeInsights } from '../src/index.js';

const LOCALES: readonly DisplayLocale[] = ['en-US', 'zh-CN', 'zh-TW'];

describe('取数与取整', () => {
  it('四项账户统计直接来自 API，两种时间各自取整，不根据速度反推', () => {
    const stats = {
      totalRuns: 3,
      totalWords: 1000,
      averageWordsPerMinute: 166.7,
      secondsSaved: 1140,
      totalDurationMs: 359_999,
    };

    expect(summarizeInsights(stats)).toEqual({
      words: 1000,
      wordsPerMinute: 166.7,
      savedMinutes: 19,
      dictationMinutes: 5,
    });
    // The saved time is rounded to the nearest whole minute, and the oral duration is only taken for the completed full minutes.
    expect(summarizeInsights({ ...stats, secondsSaved: 90 }).savedMinutes).toBe(2);
    expect(summarizeInsights({ ...stats, totalDurationMs: 360_000 }).dictationMinutes).toBe(6);
    expect(
      summarizeInsights({ ...stats, secondsSaved: 0, averageWordsPerMinute: 36 }).dictationMinutes,
    ).toBe(5);
  });

  it('账户尚无使用时保留零值，旧服务端未返回时长时保留未知', () => {
    const empty = { totalRuns: 0, totalWords: 0, averageWordsPerMinute: 0, secondsSaved: 0 };

    expect(summarizeInsights({ ...empty, totalDurationMs: 0 })).toEqual({
      words: 0,
      wordsPerMinute: 0,
      savedMinutes: 0,
      dictationMinutes: 0,
    });
    expect(summarizeInsights(empty).dictationMinutes).toBeNull();
  });
});

describe('字数缩写', () => {
  it.each(LOCALES)('%s 千起统一采用 K、M、B、T 后缀', (locale) => {
    const values = [999, 1_000, 8_600, 16_494, 22_000, 123_456, 1_234_567, 123_456_789, 1e12];

    expect(values.map((value) => formatInsightCount(value, locale))).toEqual([
      '999',
      '1K',
      '8.6K',
      '16.4K',
      '22K',
      '123.4K',
      '1.2M',
      '123.4M',
      '1T',
    ]);
  });

  it('向下截断，没到的里程碑不提前显示', () => {
    expect(formatInsightCount(9_999, 'en-US')).toBe('9.9K');
    expect(formatInsightCount(999_999, 'en-US')).toBe('999.9K');
    expect(formatInsightCount(99_999, 'zh-CN')).toBe('99.9K');
    expect(formatInsightCount(99_999_999, 'zh-TW')).toBe('99.9M');
  });

  // The unit table is a handwritten copy of CLDR data: it compares values on the complete ICU platform in a compact notation, and any deviation at any point results in failure.
  it('与完整 ICU 的紧凑记数逐值一致', () => {
    const values = [0, 1, 7, 42, 999];
    for (let magnitude = 1_000; magnitude <= 1e14; magnitude *= 10) {
      for (const factor of [1, 1.0001, 1.25, 1.999, 3.14159, 5.5, 9.9999])
        values.push(Math.floor(magnitude * factor));
    }
    for (const locale of LOCALES) {
      const platform = new Intl.NumberFormat('en-US', {
        notation: 'compact',
        maximumFractionDigits: 1,
        roundingMode: 'trunc',
      });
      for (const value of values)
        expect(formatInsightCount(value, locale), `${locale} ${value}`).toBe(
          platform.format(value),
        );
    }
  });
});

describe('时长粒度', () => {
  it('不满 1 小时只写分钟，不满 24 小时写小时与分钟，满 24 小时只写整小时', () => {
    expect(insightDurationParts(0)).toEqual([{ value: 0, unit: 'minutes' }]);
    expect(insightDurationParts(59)).toEqual([{ value: 59, unit: 'minutes' }]);
    expect(insightDurationParts(60)).toEqual([
      { value: 1, unit: 'hours' },
      { value: 0, unit: 'minutes' },
    ]);
    expect(insightDurationParts(24 * 60 - 1)).toEqual([
      { value: 23, unit: 'hours' },
      { value: 59, unit: 'minutes' },
    ]);
    expect(insightDurationParts(24 * 60)).toEqual([{ value: 24, unit: 'hours' }]);
    expect(insightDurationParts(1_234 * 60 + 59)).toEqual([{ value: 1_234, unit: 'hours' }]);
  });
});
