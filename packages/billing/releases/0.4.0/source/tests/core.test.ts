import { describe, expect, it } from 'vitest';

import {
  addCalendarMonthsAtOffset,
  addUtcCalendarYears,
  calendarDateKeyAtOffset,
  createCrockfordIdentifier,
  exceedsPrepaidHorizon,
} from '../src/index.js';

describe('billing functional core', () => {
  it('clamps calendar months in the product supplied offset', () => {
    expect(
      addCalendarMonthsAtOffset(
        new Date('2028-01-31T16:30:00.000Z'),
        1,
        8 * 60,
      ),
    ).toEqual(new Date('2028-02-29T16:30:00.000Z'));
    expect(
      calendarDateKeyAtOffset(
        new Date('2028-01-31T16:30:00.000Z'),
        8 * 60,
      ),
    ).toBe('2028-02-01');
  });

  it('clamps negative month deltas across year boundaries', () => {
    expect(
      addCalendarMonthsAtOffset(
        new Date('2028-03-31T16:30:00.000Z'),
        -1,
        8 * 60,
      ),
    ).toEqual(new Date('2028-02-29T16:30:00.000Z'));
    expect(
      addCalendarMonthsAtOffset(
        new Date('2028-01-31T16:30:00.000Z'),
        -2,
        8 * 60,
      ),
    ).toEqual(new Date('2027-11-30T16:30:00.000Z'));
  });

  it('clamps UTC calendar years without treating them as 365 days', () => {
    expect(
      addUtcCalendarYears(new Date('2028-02-29T02:15:20.123Z'), 1),
    ).toEqual(new Date('2029-02-28T02:15:20.123Z'));
  });

  it('derives the date after an offset flips the UTC year boundary', () => {
    expect(
      calendarDateKeyAtOffset(
        new Date('2028-01-01T00:30:00.000Z'),
        -60,
      ),
    ).toBe('2027-12-31');
  });

  it('evaluates prepaid horizons without a hidden clock', () => {
    expect(exceedsPrepaidHorizon({
      now: new Date('2028-01-01T00:00:00.000Z'),
      prepaidThrough: new Date('2028-12-31T00:00:00.000Z'),
      serviceMonths: 1,
      maximumMonths: 12,
      offsetMinutes: 0,
    })).toBe(true);
  });

  it('encodes caller supplied randomness without owning a product prefix', () => {
    expect(
      createCrockfordIdentifier('ORD', Uint8Array.from([0, 31, 10])),
    ).toBe('ORD0ZA');
  });
});
