import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { getLlmFromEnv, type LlmRuntime, type LlmUsage } from '@deepflywheel/llm';
import { readServerEnvironment } from '../../src/config/environment-names.js';
import {
  formatDraftRevision,
  type DraftRevisionInput,
} from '../../src/modules/speech-runs/draft-engine.js';
import { buildFullSystem } from '../../src/prompts-legacy/dictation/full.js';
import { getFullRaceRuntime } from '../../src/integrations/llm/refine-provider.js';
import {
  isCompletePrice,
  modelPriceRepository,
  type PriceRow,
} from '../../src/data-access/model-price.repository.js';
import { closeDatabase } from '../../src/platform/db/database.js';
import { tokenCost, type TokenPrice } from '../../src/modules/metering/cost-formula.js';
import { observeHttp, type HttpAttempt } from './http.mjs';

export function summary(values: number[]) {
  const ordered = values.filter(Number.isFinite).sort((a, b) => a - b);
  const middle = Math.floor(ordered.length / 2);
  return {
    count: ordered.length,
    medianMs: ordered.length
      ? ordered.length % 2
        ? ordered[middle]!
        : (ordered[middle - 1]! + ordered[middle]!) / 2
      : null,
    p95Ms: ordered.length ? ordered[Math.ceil(ordered.length * 0.95) - 1]! : null,
  };
}
export function usageCost(usage: LlmUsage | null, price: PriceRow): number | null {
  if (
    !usage ||
    !isCompletePrice(price) ||
    [
      usage.inputTokens,
      usage.outputTokens,
      usage.cacheReadInputTokens,
      usage.cacheWriteInputTokens,
    ].some((value) => value === undefined || !Number.isFinite(value) || value < 0)
  )
    return null;
  return tokenCost(usage, price as PriceRow & TokenPrice).usdMicros / 1_000_000;
}
export function isolatedSystem(system: string, id: string): string {
  return `<experiment-isolation id="${id}" />\n${system}`;
}

interface Call {
  id: string;
  model: string;
  phase: 'connection' | 'prewarm' | 'task';
  trial: string;
  startedAt: string;
  elapsedMs: number;
  status: 'running' | 'ok' | 'failed';
  errorCode?: string;
  usage: LlmUsage | null;
  diagnostics: unknown;
  costUsd: number | null;
  http: HttpAttempt[];
}
interface Trial {
  id: string;
  model: string;
  pair: number | null;
  arm: 'control' | 'prewarm' | 'natural';
  systemSha256: string;
  stopToPatchMs: number | null;
  ok: boolean;
  screeningPassed: boolean;
  errorCode?: string;
  warmFinishedBeforeStop: boolean | null;
  prewarmLeadMs: number;
  stopLagMs: number;
}
const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex');
const input: DraftRevisionInput = {
  baseRevision: 0,
  rawHistory: '',
  formattedSnapshot: '',
  newRaw: 'Fast speech to text should feel instant.',
  outputLanguage: 'auto',
  vocabulary: [],
  finalTail: true,
  context: { pageTitle: 'Synthetic cache benchmark' },
};

async function main() {
  const { values } = parseArgs({
    options: {
      live: { type: 'boolean', default: false },
      pairs: { type: 'string', default: '6' },
      'lead-ms': { type: 'string', default: '4000' },
      model: { type: 'string', default: 'all' },
      out: { type: 'string' },
    },
  });
  const pairs = Number(values.pairs),
    leadMs = Number(values['lead-ms']);
  if (
    !Number.isInteger(pairs) ||
    pairs < 1 ||
    pairs > 12 ||
    !Number.isInteger(leadMs) ||
    leadMs < 0 ||
    leadMs > 10000 ||
    !['all', 'primary', 'secondary'].includes(values.model!)
  )
    throw new Error('Invalid experiment parameters');
  const root = fileURLToPath(new URL('../../../../', import.meta.url));
  const system = buildFullSystem(input);
  const plan = {
    pairsPerModel: pairs,
    prewarmLeadMs: leadMs,
    modelSelection: values.model,
    expectedCallsPerModelWithoutRepair: pairs * 3 + 3,
    fixedSystemChars: system.length,
    scope: 'synthetic text stop to validated Patch; no ASR, transport or editor delivery',
    isolation: 'unique leading tag per arm; identical tag and System for A and B',
    priceSource:
      'local current model_prices; estimate from provider-reported token usage, not invoice',
  };
  if (!values.live) {
    console.log(JSON.stringify({ dryRun: true, ...plan }, null, 2));
    return;
  }
  const primary = getLlmFromEnv({ env: readServerEnvironment() });
  const secondary = getFullRaceRuntime();
  const runtimes =
    values.model === 'primary'
      ? [primary]
      : values.model === 'secondary'
        ? [secondary]
        : [primary, secondary];
  if (runtimes.some((runtime) => !runtime || runtime.identity.provider !== 'bedrock'))
    throw new Error('Expected configured Bedrock runtimes');
  const models = runtimes as LlmRuntime[];
  const prices = new Map<string, PriceRow>();
  try {
    for (const runtime of models) {
      const price = await modelPriceRepository.current('llm', runtime.identity.model);
      if (!price || !isCompletePrice(price)) throw new Error('Complete model price required');
      prices.set(runtime.identity.model, price);
    }
  } finally {
    await closeDatabase();
  }
  const directory = values.out
    ? path.resolve(values.out)
    : path.join(root, 'artifacts/server/benchmarks', `cache-prewarm-${Date.now()}`);
  mkdirSync(directory, { recursive: true });
  const calls: Call[] = [],
    trials: Trial[] = [];
  const callScope = new AsyncLocalStorage<Call>();
  const observer = observeHttp(undefined, (event) => {
    if (event.type === 'http_started') {
      const owner = callScope.getStore();
      if (owner) owner.http.push(observer.attempts[event.attempt as number]!);
    }
  });
  const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim();
  const worktreeDirty = Boolean(
    execFileSync('git', ['status', '--porcelain'], { cwd: root, encoding: 'utf8' }).trim(),
  );
  const save = () => {
    const modelSummaries = models.map((runtime) => {
      const model = runtime.identity.model;
      return {
        model,
        price: prices.get(model),
        groups: Object.fromEntries(
          ['control', 'prewarm', 'natural'].map((arm) => {
            const selected = trials.filter((trial) => trial.model === model && trial.arm === arm);
            const ids = new Set(selected.map((trial) => trial.id));
            const billable = calls.filter((call) => ids.has(call.trial));
            const tasks = billable.filter((call) => call.phase === 'task');
            return [
              arm,
              {
                attempts: selected.length,
                succeeded: selected.filter((trial) => trial.ok).length,
                screened: selected.filter((trial) => trial.screeningPassed).length,
                latency: summary(
                  selected.flatMap((trial) =>
                    trial.stopToPatchMs === null ? [] : [trial.stopToPatchMs],
                  ),
                ),
                httpRequests: billable.reduce((total, call) => total + call.http.length, 0),
                logicalCalls: billable.length,
                unknownCostCalls: billable.filter((call) => call.costUsd === null).length,
                costUsd: billable.every((call) => call.costUsd !== null)
                  ? billable.reduce((total, call) => total + call.costUsd!, 0)
                  : null,
                taskCacheHitCalls: tasks.filter(
                  (call) => (call.usage?.cacheReadInputTokens ?? 0) > 0,
                ).length,
                warmReadyAtStop: selected.filter((trial) => trial.warmFinishedBeforeStop === true)
                  .length,
              },
            ];
          }),
        ),
      };
    });
    const report = {
      schemaVersion: 1,
      ...plan,
      head,
      worktreeDirty,
      scriptSha256: digest(readFileSync(fileURLToPath(import.meta.url))),
      systemSha256: digest(system),
      inputSha256: digest(JSON.stringify(input)),
      modelSummaries,
      totalHttpRequests: observer.attempts.length,
      unknownCostCalls: calls.filter((call) => call.costUsd === null).length,
      knownCostUsd: calls.reduce((total, call) => total + (call.costUsd ?? 0), 0),
      calls,
      trials,
    };
    writeFileSync(path.join(directory, 'report.json'), JSON.stringify(report, null, 2));
    return report;
  };
  async function generate(
    runtime: LlmRuntime,
    phase: Call['phase'],
    trial: string,
    request: Parameters<LlmRuntime['generate']>[0],
  ) {
    if (calls.reduce((total, call) => total + (call.costUsd ?? 0), 0) > 2)
      throw new Error('Experiment $2 budget reached');
    const call: Call = {
      id: randomUUID(),
      model: runtime.identity.model,
      phase,
      trial,
      startedAt: new Date().toISOString(),
      elapsedMs: 0,
      status: 'running',
      usage: null,
      diagnostics: null,
      costUsd: null,
      http: [],
    };
    calls.push(call);
    const started = performance.now();
    save();
    try {
      const result = await callScope.run(call, () => runtime.generate(request));
      call.status = 'ok';
      call.usage = result.usage;
      call.diagnostics = result.diagnostics ?? null;
      call.costUsd = usageCost(result.usage, prices.get(call.model)!);
      return result;
    } catch (error) {
      call.status = 'failed';
      call.errorCode = safeError(error);
      throw error;
    } finally {
      call.elapsedMs = performance.now() - started;
      save();
    }
  }
  async function trial(runtime: LlmRuntime, arm: Trial['arm'], pair: number | null) {
    const id = randomUUID();
    const fixed = arm === 'natural' ? system : isolatedSystem(system, id);
    const row: Trial = {
      id,
      model: runtime.identity.model,
      pair,
      arm,
      systemSha256: digest(fixed),
      stopToPatchMs: null,
      ok: false,
      screeningPassed: false,
      warmFinishedBeforeStop: null,
      prewarmLeadMs: arm === 'prewarm' ? leadMs : 0,
      stopLagMs: 0,
    };
    trials.push(row);
    let warmFinished = false;
    const warmStarted = performance.now();
    const warming =
      arm === 'prewarm'
        ? generate(runtime, 'prewarm', id, {
            messages: [
              { role: 'system', content: fixed },
              { role: 'user', content: '仅回复一个空 JSON 对象。' },
            ],
            maxOutputTokens: 64,
          }).then(
            () => {
              warmFinished = true;
            },
            () => {
              warmFinished = true;
            },
          )
        : null;
    if (warming) {
      await delay(Math.max(0, leadMs - (performance.now() - warmStarted)));
      row.warmFinishedBeforeStop = warmFinished;
      row.stopLagMs = Math.max(0, performance.now() - warmStarted - leadMs);
    }
    const stop = performance.now();
    const wrapped: LlmRuntime = {
      ...runtime,
      generate: (request) => generate(runtime, 'task', id, request),
    };
    try {
      const result = await formatDraftRevision(
        { ...input, system: fixed },
        wrapped,
        null,
        null,
        null,
      );
      row.stopToPatchMs = performance.now() - stop;
      row.ok = true;
      row.screeningPassed = /fast.*speech.*text.*feel.*instant/isu.test(result.formattedText);
    } catch (error) {
      row.errorCode = safeError(error);
    }
    await warming;
    save();
    const own = calls.filter((call) => call.trial === id);
    console.log(
      JSON.stringify({
        model: row.model,
        arm,
        pair,
        stopToPatchMs: row.stopToPatchMs,
        ok: row.ok,
        warmReady: row.warmFinishedBeforeStop,
        cacheReadTokens: own
          .filter((call) => call.phase === 'task')
          .map((call) => call.usage?.cacheReadInputTokens),
        httpRequests: own.reduce((total, call) => total + call.http.length, 0),
      }),
    );
  }
  try {
    for (const runtime of models) {
      await generate(runtime, 'connection', `connection-${runtime.identity.model}`, {
        messages: [{ role: 'user', content: 'Reply OK.' }],
        maxOutputTokens: 64,
      });
      for (let pair = 0; pair < pairs; pair++) {
        for (const arm of pair % 2
          ? (['prewarm', 'control'] as const)
          : (['control', 'prewarm'] as const))
          await trial(runtime, arm, pair);
      }
      await trial(runtime, 'natural', null);
      await trial(runtime, 'natural', null);
    }
  } finally {
    const report = save();
    observer.stop();
    console.log(
      JSON.stringify({
        report: path.join(directory, 'report.json'),
        modelSummaries: report.modelSummaries,
        totalHttpRequests: report.totalHttpRequests,
        knownCostUsd: report.knownCostUsd,
        unknownCostCalls: report.unknownCostCalls,
      }),
    );
  }
  if (
    calls.some((call) => call.http.length === 0 || call.status === 'failed') ||
    trials.some((row) => !row.ok || !row.screeningPassed)
  )
    process.exitCode = 1;
}
function safeError(error: unknown) {
  return typeof (error as { code?: unknown })?.code === 'string'
    ? String((error as { code: string }).code)
    : 'unknown';
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
