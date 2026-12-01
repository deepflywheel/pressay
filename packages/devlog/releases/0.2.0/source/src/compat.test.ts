import assert from 'node:assert/strict';
import test from 'node:test';

import * as diagnostics from '@deepflywheel/diagnostics';

import * as devlog from './index.js';

// Control Plane governance.md：re-export 必须是同一实现引用，禁止退化为副本。
test('devlog re-exports the diagnostics kernel by reference', () => {
  assert.strictEqual(
    devlog.decodeDevlogRecord,
    diagnostics.decodeDiagnosticsRecord
  );
  assert.strictEqual(devlog.isDevlogRecord, diagnostics.isDiagnosticsRecord);
  assert.strictEqual(
    devlog.createDevlogRecord,
    diagnostics.createDiagnosticsRecord
  );
  assert.strictEqual(
    devlog.sanitizeDevlogRecord,
    diagnostics.sanitizeDiagnosticsRecord
  );
  assert.strictEqual(
    devlog.normalizeDevlogEventName,
    diagnostics.normalizeDiagnosticsEventName
  );
  assert.strictEqual(
    devlog.sanitizeDevlogAttributes,
    diagnostics.sanitizeDiagnosticsAttributes
  );
  assert.strictEqual(
    devlog.sanitizeDevlogAttribute,
    diagnostics.sanitizeDiagnosticsAttribute
  );
  assert.strictEqual(
    devlog.isControlledDevlogString,
    diagnostics.isControlledDiagnosticsString
  );
  assert.strictEqual(
    devlog.summarizeDevlogUrl,
    diagnostics.summarizeDiagnosticsUrl
  );
  assert.strictEqual(devlog.createTraceContext, diagnostics.createTraceContext);
  assert.strictEqual(devlog.parseTraceparent, diagnostics.parseTraceparent);
  assert.strictEqual(devlog.TRACE_HEADERS, diagnostics.TRACE_HEADERS);
  assert.strictEqual(
    devlog.DEVLOG_SCHEMA_VERSION,
    diagnostics.DIAGNOSTICS_SCHEMA_VERSION
  );
  assert.strictEqual(
    devlog.DEVLOG_LEVEL_ORDER,
    diagnostics.DIAGNOSTICS_LEVEL_ORDER
  );
});

test('runtime is a controlled token grammar, not a company enum', () => {
  assert.ok(diagnostics.isDiagnosticsRuntime('desktop-main'));
  assert.ok(diagnostics.isDiagnosticsRuntime('browser-extension-background'));
  assert.ok(diagnostics.isDiagnosticsRuntime('a'));
  assert.ok(!diagnostics.isDiagnosticsRuntime(''));
  assert.ok(!diagnostics.isDiagnosticsRuntime('Desktop-Main'));
  assert.ok(!diagnostics.isDiagnosticsRuntime('desktop--main'));
  assert.ok(!diagnostics.isDiagnosticsRuntime('-desktop'));
  assert.ok(!diagnostics.isDiagnosticsRuntime('desktop-'));
  assert.ok(!diagnostics.isDiagnosticsRuntime('a'.repeat(33)));
  assert.ok(diagnostics.isDiagnosticsRuntime('a'.repeat(32)));
});
