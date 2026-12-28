import { expect, it } from 'vitest';
import { compareRecovery } from '../../../src/renderer/audio/recovery-comparison.js';

it('returns counts and flags only, with no transcript fragments', () => {
  expect(compareRecovery('今天 ３点发。', '今天4点不发')).toEqual({
    inserted: 1,
    deleted: 0,
    replaced: 1,
    digitsChanged: true,
    timeChanged: true,
    negationChanged: true,
  });
  expect(compareRecovery('Send!', 'send.')).toMatchObject({ inserted: 0, deleted: 0, replaced: 0 });
  expect(compareRecovery('a', 'b'.repeat(1000))).toBeUndefined();
});
