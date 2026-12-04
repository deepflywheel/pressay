import { z } from 'zod';

const MAXIMA = new WeakMap<object, number>();

/** Contract text limits measured in UTF-16 code units. */
export function maxUtf16Length(maximum: number) {
  const check = z.check<string>(({ value, issues }) => {
    if (value.length > maximum) {
      issues.push({ code: 'too_big', origin: 'string', maximum, inclusive: true, input: value });
    }
  });
  MAXIMA.set(check, maximum);
  return check;
}

/** For contract field reconciliation only: the UTF-16 maximum a check from maxUtf16Length enforces. */
export function contractUtf16MaxLength(check: object): number | undefined {
  return MAXIMA.get(check);
}
