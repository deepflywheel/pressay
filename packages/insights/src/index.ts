import type { DisplayLocale, UsageStats } from '@pressay/contracts';

/** The four numerical values for account statistics on the homepage. */
export interface InsightsSummary {
  readonly words: number;
  readonly wordsPerMinute: number;
  readonly savedMinutes: number;
  readonly dictationMinutes: number | null;
}

/** Directly use server-side results, do not recalculate from local history, and do not infer the oral duration not provided by the old interface. */
export function summarizeInsights(stats: UsageStats): InsightsSummary {
  return {
    words: stats.totalWords,
    wordsPerMinute: stats.averageWordsPerMinute,
    savedMinutes: Math.round(stats.secondsSaved / 60),
    dictationMinutes:
      stats.totalDurationMs === undefined ? null : Math.floor(stats.totalDurationMs / 60_000),
  };
}

/** CLDR: Compact units for short measurement, shared among all interface languages; Hermes does not support Intl compact. */
const COMPACT_UNITS: readonly (readonly [size: number, suffix: string])[] = [
  [1e12, 'T'],
  [1e9, 'B'],
  [1e6, 'M'],
  [1e3, 'K'],
];

/**
 * The number of characters will be abbreviated with suffixes such as K, M, B, and T. The number of characters will be rounded to one decimal place and truncated towards the lower end: 9,960 characters will not be displayed as 10K.
 * Truncate the integer before passing it to the platform formatting, as the platform's rounding rules do not affect the result.
 */
export function formatInsightCount(value: number, locale: DisplayLocale): string {
  const whole = Math.max(0, Math.floor(value));
  const unit = COMPACT_UNITS.find(([size]) => whole >= size);
  const mantissa = unit ? Math.floor((whole * 10) / unit[0]) / 10 : whole;
  const digits = mantissa.toLocaleString(locale, { maximumFractionDigits: 1, useGrouping: false });
  return unit ? `${digits}${unit[1]}` : digits;
}

interface DurationPart {
  readonly value: number;
  readonly unit: 'hours' | 'minutes';
}

/** Convert duration to different granularities: For durations less than 1 hour, only minutes should be recorded; for durations less than 24 hours, both hours and minutes should be recorded; for durations equal to or greater than 24 hours, only the full hour should be recorded. */
export function insightDurationParts(minutes: number): readonly DurationPart[] {
  const hours = Math.floor(minutes / 60);
  if (hours < 1) return [{ value: minutes, unit: 'minutes' }];
  if (hours < 24)
    return [
      { value: hours, unit: 'hours' },
      { value: minutes % 60, unit: 'minutes' },
    ];
  return [{ value: hours, unit: 'hours' }];
}
