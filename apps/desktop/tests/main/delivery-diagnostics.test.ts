import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import {
  deliveryRecord,
  recordDeliveryIssue,
} from '../../src/main/diagnostics/delivery-diagnostics.js';
const runtime = vi.hoisted(() => ({ isPackaged: false, getPath: vi.fn() }));
vi.mock('electron', () => ({ app: runtime }));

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

it('serializes rotation and keeps only the newest two local files without raw native payloads', async () => {
  const root = await mkdtemp(join(tmpdir(), 'pressay-delivery-'));
  const file = join(root, 'delivery.jsonl');
  const versions = { ...process.versions, electron: 'test' };
  const original = Object.getOwnPropertyDescriptor(process, 'versions')!;
  try {
    Object.defineProperty(process, 'versions', { ...original, value: versions });
    runtime.getPath.mockReturnValue(root);
    recordDeliveryIssue('target-lost');
    expect(runtime.getPath).not.toHaveBeenCalled();
    runtime.isPackaged = true;
    const full = 'x'.repeat(65536);
    await writeFile(file, full);
    await writeFile(file + '.previous', 'obsolete');
    recordDeliveryIssue({
      inserted: false,
      stage: 'modifier_held',
      reason: 'paste_not_consumed',
      readerApp: 'sensitive',
      observationTargetId: 'sensitive',
    });
    recordDeliveryIssue('target-unwritable');
    await vi.waitFor(async () => {
      const log = await readFile(file, 'utf8');
      expect(log).not.toContain('sensitive');
      expect(
        log
          .trim()
          .split('\n')
          .map((line) => JSON.parse(line).reason),
      ).toEqual(['paste_not_consumed', 'target-unwritable']);
    });
    expect((await readdir(root)).sort()).toEqual(['delivery.jsonl', 'delivery.jsonl.previous']);
    expect(await readFile(file + '.previous', 'utf8')).toBe(full);
  } finally {
    Object.defineProperty(process, 'versions', original);
    runtime.isPackaged = false;
    runtime.getPath.mockReset();
    await rm(root, { recursive: true, force: true });
  }
});
