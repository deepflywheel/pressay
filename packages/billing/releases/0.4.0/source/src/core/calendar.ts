export interface ServiceWindow {
  readonly startsAt: Date;
  readonly endsAt: Date;
}

function requireOffsetMinutes(value: number): void {
  if (!Number.isInteger(value) || value < -24 * 60 || value > 24 * 60) {
    throw new TypeError('calendar offset must be an integer number of minutes');
  }
}

function daysInUtcMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
}

export function addCalendarMonthsAtOffset(
  value: Date,
  months: number,
  offsetMinutes: number,
): Date {
  if (!Number.isInteger(months)) {
    throw new TypeError('calendar month delta must be an integer');
  }
  requireOffsetMinutes(offsetMinutes);
  const offsetMs = offsetMinutes * 60_000;
  const local = new Date(value.getTime() + offsetMs);
  const targetMonthIndex = local.getUTCMonth() + months;
  const targetYear = local.getUTCFullYear() + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const targetDay = Math.min(
    local.getUTCDate(),
    daysInUtcMonth(targetYear, targetMonth),
  );
  return new Date(
    Date.UTC(
      targetYear,
      targetMonth,
      targetDay,
      local.getUTCHours(),
      local.getUTCMinutes(),
      local.getUTCSeconds(),
      local.getUTCMilliseconds(),
    ) - offsetMs,
  );
}

export function addUtcCalendarMonths(value: Date, months: number): Date {
  return addCalendarMonthsAtOffset(value, months, 0);
}

export function addUtcCalendarYears(value: Date, years: number): Date {
  if (!Number.isInteger(years)) {
    throw new TypeError('calendar year delta must be an integer');
  }
  return addCalendarMonthsAtOffset(value, years * 12, 0);
}

export function calendarDateKeyAtOffset(
  value: Date,
  offsetMinutes: number,
): string {
  requireOffsetMinutes(offsetMinutes);
  const local = new Date(value.getTime() + offsetMinutes * 60_000);
  return [
    local.getUTCFullYear().toString().padStart(4, '0'),
    (local.getUTCMonth() + 1).toString().padStart(2, '0'),
    local.getUTCDate().toString().padStart(2, '0'),
  ].join('-');
}

export function calendarMonthWindowAtOffset(
  value: Date,
  offsetMinutes: number,
): ServiceWindow {
  requireOffsetMinutes(offsetMinutes);
  const offsetMs = offsetMinutes * 60_000;
  const local = new Date(value.getTime() + offsetMs);
  const startsAt = new Date(
    Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), 1) - offsetMs,
  );
  return {
    startsAt,
    endsAt: addCalendarMonthsAtOffset(startsAt, 1, offsetMinutes),
  };
}

export function serviceWindowAfterPrepaid(input: {
  readonly paidAt: Date;
  readonly prepaidThrough: Date | null;
  readonly months: number;
  readonly offsetMinutes: number;
}): ServiceWindow {
  if (!Number.isInteger(input.months) || input.months < 1) {
    throw new TypeError('service period months must be a positive integer');
  }
  const startsAt =
    input.prepaidThrough && input.prepaidThrough > input.paidAt
      ? input.prepaidThrough
      : input.paidAt;
  return {
    startsAt,
    endsAt: addCalendarMonthsAtOffset(
      startsAt,
      input.months,
      input.offsetMinutes,
    ),
  };
}

export function exceedsPrepaidHorizon(input: {
  readonly now: Date;
  readonly prepaidThrough: Date | null;
  readonly serviceMonths: number;
  readonly maximumMonths: number;
  readonly offsetMinutes: number;
}): boolean {
  if (!Number.isInteger(input.maximumMonths) || input.maximumMonths < 1) {
    throw new TypeError('maximum prepaid months must be a positive integer');
  }
  const nextWindow = serviceWindowAfterPrepaid({
    paidAt: input.now,
    prepaidThrough: input.prepaidThrough,
    months: input.serviceMonths,
    offsetMinutes: input.offsetMinutes,
  });
  return nextWindow.endsAt > addCalendarMonthsAtOffset(
    input.now,
    input.maximumMonths,
    input.offsetMinutes,
  );
}

export function entitlementStatusAt(
  startsAt: Date,
  endsAt: Date,
  now: Date,
): 'scheduled' | 'active' | 'expired' {
  if (startsAt.getTime() > now.getTime()) return 'scheduled';
  if (endsAt.getTime() <= now.getTime()) return 'expired';
  return 'active';
}
