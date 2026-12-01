import { expect, it } from 'vitest';

import { canInsertWritingResult } from '../../../src/main/voice/writing-delivery.js';

it('写作成果只能插入身份稳定且明确无选区的可编辑目标', () => {
  const target = { selection: null, selectionKnownEmpty: true, editable: true, stable: true };

  expect(canInsertWritingResult(target)).toBe(true);
  expect(canInsertWritingResult({ ...target, selection: '已有选区' })).toBe(false);
  expect(canInsertWritingResult({ ...target, selectionKnownEmpty: false })).toBe(false);
  expect(canInsertWritingResult({ ...target, editable: false })).toBe(false);
  expect(canInsertWritingResult({ ...target, stable: false })).toBe(false);
});
