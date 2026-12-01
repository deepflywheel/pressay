import { z } from 'zod';

/** Contract text limits measured in UTF-16 code units. */
export function maxUtf16Length(maximum: number) {
  return z.check<string>(({ value, issues }) => {
    if (value.length > maximum) {
      issues.push({ code: 'too_big', origin: 'string', maximum, inclusive: true, input: value });
    }
  });
}
