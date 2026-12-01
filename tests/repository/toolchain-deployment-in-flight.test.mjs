import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  DEFAULT_DRAIN_BUDGET_MS,
  DRAIN_GRACE_MS,
  MAX_DRAIN_BUDGET_MS,
  NON_CARRIER_KILL_TIMEOUT_MS,
  killTimeoutMs,
  validateInFlightDeclarations,
} from '../../scripts/toolchain/scripts/deployment/in-flight.mjs';

const registration = (processes) => ({ fixture: { id: 'fixture', processes } });

test('缺少 inFlight.carries 的进程使登记无效，不给默认值', () => {
  assert.throws(
    () => validateInFlightDeclarations(registration([{ id: 'server' }])),
    /缺少在途工作声明/u,
  );
  assert.throws(
    () =>
      validateInFlightDeclarations(registration([{ id: 'server', inFlight: { carries: 'yes' } }])),
    /缺少在途工作声明/u,
  );
});

test('关停超时由在途声明推导：承载进程为预算加余量，非承载固定 8 秒', () => {
  const owner = { id: 'fixture' };
  assert.equal(
    killTimeoutMs(owner, { id: 'web', inFlight: { carries: false } }),
    NON_CARRIER_KILL_TIMEOUT_MS,
  );
  assert.equal(
    killTimeoutMs(owner, { id: 'server', inFlight: { carries: true } }),
    DEFAULT_DRAIN_BUDGET_MS + DRAIN_GRACE_MS,
  );
  assert.equal(
    killTimeoutMs(owner, {
      id: 'server',
      inFlight: { carries: true, drainBudgetMs: 10_000 },
    }),
    12_000,
  );
});

test('预算越界、非承载进程带预算或证据都使部署失败', () => {
  assert.throws(
    () =>
      validateInFlightDeclarations(
        registration([
          {
            id: 'server',
            inFlight: { carries: true, drainBudgetMs: MAX_DRAIN_BUDGET_MS + 1 },
          },
        ]),
      ),
    /排空预算/u,
  );
  assert.throws(
    () =>
      validateInFlightDeclarations(
        registration([{ id: 'web', inFlight: { carries: false, drainBudgetMs: 1_000 } }]),
      ),
    /不得给出 drainBudgetMs/u,
  );
  assert.throws(
    () =>
      validateInFlightDeclarations(
        registration([{ id: 'web', inFlight: { carries: false, evidence: 'x.test.ts' } }]),
      ),
    /不得登记 evidence/u,
  );
});

test('登记的行为证据文件必须存在', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'df-in-flight-'));
  const evidence = path.join(dir, 'shutdown.test.ts');
  assert.throws(
    () =>
      validateInFlightDeclarations(
        registration([{ id: 'server', inFlight: { carries: true, evidence } }]),
      ),
    /在途行为证据不存在/u,
  );
  writeFileSync(evidence, '');
  validateInFlightDeclarations(
    registration([{ id: 'server', inFlight: { carries: true, evidence } }]),
  );
});
