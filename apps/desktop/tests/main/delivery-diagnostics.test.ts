import { expect, it, vi } from 'vitest';
import { deliveryRecord } from '../../src/main/diagnostics/delivery-diagnostics.js';
vi.mock('electron', () => ({ app: { isPackaged: false } }));

it('excludes untrusted stage strings, app names, focus identity and malformed timings from local diagnostics', () => {
  const record = deliveryRecord({
    inserted: false,
    reason: 'clipboard_protected',
    stage: 'private',
    observationTargetId: 'private',
    readerApp: 'private',
    skippedReaderApp: 'private',
    readWaitMs: -5,
    precheckMs: NaN,
  });
  expect(JSON.stringify(record)).not.toContain('private');
  expect(record).toMatchObject({
    stage: 'helper',
    reason: 'clipboard_protected',
    evidence: 'not_confirmed',
    readWaitMs: undefined,
    precheckMs: undefined,
  });
  expect(deliveryRecord('private').reason).toBeUndefined();
});

it('distinguishes a recovered target read from unattributed handoff and ordinary fallback', () => {
  expect(
    deliveryRecord({
      inserted: true,
      reason: null,
      stage: 'target_read',
      readWaitMs: 0,
      waited: true,
    }),
  ).toMatchObject({ evidence: 'target_read', waited: true, readWaitMs: 0 });
  expect(
    deliveryRecord({ inserted: true, reason: null, stage: 'reader_unknown', readWaitMs: 15 })
      .evidence,
  ).toBe('unattributed_read');
  expect(
    deliveryRecord({
      inserted: false,
      reason: 'paste_not_consumed',
      stage: 'modifier_held',
      clipboardCopied: true,
    }).evidence,
  ).toBe('copied');
  expect(deliveryRecord('secure')).toMatchObject({ stage: 'fallback', reason: 'secure' });
});
