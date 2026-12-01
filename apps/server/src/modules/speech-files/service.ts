import type { SpeechFileGrant } from '@deepflywheel/speech/file-server';
import {
  SPEECH_FILE_MAX_BYTES,
  SPEECH_FILE_MAX_DURATION_MS,
  type GrantSpeechFileBody,
  type GrantSpeechFileResponse,
  type CompleteSpeechFileBody,
  type SpeechFileTask,
} from '@pressay/contracts';
import { getServerEnv } from '../../config/env.js';
import {
  speechFileRepository,
  type SpeechFileRow,
} from '../../data-access/speech-file.repository.js';
import { userRepository } from '../../data-access/user.repository.js';
import { dictionaryRepository } from '../../data-access/dictionary.repository.js';
import { isCompletePrice, modelPriceRepository } from '../../data-access/model-price.repository.js';
import { recordCosts } from '../metering/record-usage.js';
import { recordAlarmMetric } from '../../platform/alarm-metrics.js';
import { countSpeechFileFailure } from './file-failure-alarm.js';
import { failure, type ServiceResult } from '../../platform/http/service-result.js';
import { getFileSpeechRuntime } from './configuration.js';

export function createSpeechFileService(
  overrides: Partial<{
    enabled(): boolean;
    now(): Date;
    allowed(userId: string): Promise<boolean>;
    priced(): Promise<boolean>;
    issue(): Promise<SpeechFileGrant>;
    terms(userId: string): Promise<string[]>;
    costs(row: SpeechFileRow): Promise<void>;
  }> = {},
) {
  const d = {
    enabled: () => getServerEnv().DF_SPEECH_FILE_ENABLED && getServerEnv().DF_REALM === 'global',
    now: () => new Date(),
    allowed: async (userId: string) => Boolean(await userRepository.findById(userId)),
    priced: async () =>
      isCompletePrice(await modelPriceRepository.current('asr', 'scribe_v2', new Date())),
    issue: () => {
      const runtime = getFileSpeechRuntime();
      if (runtime.provider !== 'elevenlabs') throw new Error('Unsupported file region');
      return runtime.issueGrant();
    },
    terms: async (userId: string) =>
      (await dictionaryRepository.pull(userId, 0)).entries
        .filter((row) => !row.deletedAt)
        .slice(0, 200)
        .map((row) => row.word),
    costs: async (row: SpeechFileRow) => {
      if (row.user_id && row.mode && row.duration_ms !== null)
        await recordCosts({
          userId: row.user_id,
          requestId: `speech-file:${row.id}`,
          feature: row.mode === 'command' ? 'command' : 'dictate',
          llm: [],
          asr: { model: row.model, asrDurationMs: row.duration_ms, estimated: true },
        });
    },
    ...overrides,
  };
  const repo = speechFileRepository;
  const view = (row: SpeechFileRow): SpeechFileTask => ({
    id: row.id,
    requestId: row.request_id,
    provider: row.provider,
    status: row.status,
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
    durationMs: row.duration_ms,
    retryAfterMs: 1000,
    ...(row.error_code ? { errorCode: row.error_code } : {}),
  });
  const grantTask = (row: SpeechFileRow): GrantSpeechFileResponse['task'] => ({
    id: row.id,
    requestId: row.request_id,
    status: row.status,
  });
  function capabilities() {
    let ready = d.enabled();
    if (ready && !overrides.issue) {
      try {
        ready = getFileSpeechRuntime().provider === 'elevenlabs';
      } catch {
        ready = false;
      }
    }
    return {
      enabled: ready,
      provider: ready ? ('elevenlabs' as const) : null,
      maxBytes: SPEECH_FILE_MAX_BYTES,
      maxDurationMs: SPEECH_FILE_MAX_DURATION_MS,
    };
  }
  async function current(row: SpeechFileRow): Promise<SpeechFileRow> {
    if (['prepared', 'running'].includes(row.status) && row.deadline_at <= d.now()) {
      await repo.expireDirect(row.id, row.user_id!, d.now());
      return (await repo.get(row.id, row.user_id!)) ?? row;
    }
    return row;
  }
  async function grant(
    userId: string,
    body: GrantSpeechFileBody,
  ): Promise<ServiceResult<GrantSpeechFileResponse>> {
    let row = await repo.findByRequestId(userId, body.requestId);
    const existing = (task: SpeechFileRow): ServiceResult<GrantSpeechFileResponse> => ({
      ok: true,
      body: { task: grantTask(task), grant: null, terms: [] },
    });
    if (row) {
      if (row.provider !== 'elevenlabs') return failure('not_found', '任务不存在');
      row = await current(row);
      // The recovery of status does not depend on newly issued configurations; unknown authorizations are never reissued.
      if (row.status !== 'prepared') return existing(row);
    }
    if (!capabilities().enabled || !(await d.allowed(userId)) || !(await d.priced())) {
      return failure('upstream_unavailable', '文件直传尚未就绪');
    }
    if (!row) {
      const reserved = await repo.reserve({
        userId,
        body,
        provider: 'elevenlabs',
        model: 'scribe_v2',
        now: d.now(),
      });
      if ('error' in reserved) return failure('conflict', '录音身份冲突');
      row = await current(reserved.row);
      if (row.provider !== 'elevenlabs') return failure('not_found', '任务不存在');
      if (row.status !== 'prepared') return existing(row);
    }
    const terms = await d.terms(userId);
    // Read the dictionary first, then atomicly receive the item; even if the process crashes after the issuance starts, the second key will not be issued.
    if (!(await repo.claimDirectGrant(row.id, userId, d.now()))) {
      const latest = await repo.get(row.id, userId);
      return latest ? existing(await current(latest)) : failure('not_found', '任务不存在');
    }
    // Only failures caused by the provider's own issuance are counted as alarms; failures in local verification after issuance are not provider-related issues.
    let issuing = true;
    try {
      const issued = await d.issue();
      issuing = false;
      if (issued.provider !== 'elevenlabs') throw new Error('Unsupported file provider');
      const latest = await repo.get(row.id, userId);
      if (
        !latest ||
        latest.status !== 'running' ||
        latest.deadline_at <= d.now() ||
        !(await d.allowed(userId))
      )
        return failure('conflict', '文件授权已撤销');
      return { ok: true, body: { task: grantTask(latest), grant: issued, terms } };
    } catch {
      if (issuing) recordAlarmMetric('SpeechFileGrant', { Outcome: 'failed' });
      return failure('upstream_unavailable', '文件授权结果未知');
    }
  }
  async function status(userId: string, id: string): Promise<ServiceResult<SpeechFileTask>> {
    const row = await repo.get(id, userId);
    return row ? { ok: true, body: view(row) } : failure('not_found', '任务不存在');
  }
  async function complete(
    userId: string,
    body: CompleteSpeechFileBody,
  ): Promise<ServiceResult<SpeechFileTask>> {
    const found = await repo.findByRequestId(userId, body.requestId);
    if (!found || found.provider !== 'elevenlabs') return failure('not_found', '任务不存在');
    const row = await current(found);
    if (!(await d.allowed(userId))) return failure('conflict', '任务不再接受结果');
    const reported = await repo.reportCompletion(row.id, userId, body, d.now());
    if (!reported) return failure('conflict', '任务终态或计量信息冲突');
    // Alerts are only counted when the task fails for the first time; re-reports and expired clean-ups are not counted repeatedly.
    if (body.status === 'failed' && row.status !== 'failed' && reported.status === 'failed')
      countSpeechFileFailure(userId);
    await work(row.id);
    const latest = await repo.get(row.id, userId);
    if (!latest) return failure('not_found', '任务不存在');
    return { ok: true, body: view(latest) };
  }
  async function canRefine(userId: string, id: string) {
    const row = await repo.get(id, userId);
    return Boolean(
      row?.status === 'succeeded' &&
      row.duration_ms !== null &&
      row.expires_at > d.now() &&
      (await d.allowed(userId)),
    );
  }
  async function work(id: string) {
    let row = await repo.acquire(id, d.now());
    if (!row) return;
    const lease = row;
    try {
      const metered = row.mode !== null && row.duration_ms !== null;
      const known =
        ['succeeded', 'failed', 'acknowledged'].includes(row.status) ||
        (row.status === 'abandoned' && metered);
      if (!known && row.grant_started_at && row.deadline_at > d.now()) return;
      if (row.status === 'prepared' && row.deadline_at > d.now()) return;
      if (row.grant_started_at && metered && !row.cost_recorded) {
        await d.costs(row);
        row = await repo.update(row, { cost_recorded: true }, d.now());
        if (!row) return;
      }
      await repo.update(
        row,
        {
          settled: true,
          ...(['prepared', 'running'].includes(row.status)
            ? { status: 'failed' as const, error_code: 'expired' as const }
            : {}),
        },
        d.now(),
      );
    } finally {
      await repo.release(lease, d.now());
    }
  }
  let ticking: Promise<void> | null = null;
  function tick(): Promise<void> {
    if (ticking) return ticking;
    ticking = (async () => {
      await Promise.all((await repo.due(d.now())).map(work));
      await repo.purge(d.now());
    })().finally(() => {
      ticking = null;
    });
    return ticking;
  }
  return { capabilities, grant, complete, status, canRefine, work, tick };
}

export const speechFileService = createSpeechFileService();
