import Fastify from 'fastify';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { resetServerEnvForTests } from '../../src/config/env.js';
import { __setSpeechRunTicketLedgerForTests } from '../../src/data-access/speech-run-ticket.repository.js';
import { installTicketSweeper } from '../../src/modules/speech-runs/route.js';
import { createMemorySpeechRunTicketLedger } from '../helpers/memory-stores.js';

vi.mock('../../src/data-access/speech-policy.repository.js', () => ({
  speechPolicyRepository: { get: vi.fn(async () => ({ enabledProviderIds: [] })) },
}));

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  resetServerEnvForTests();
});

describe('票据清扫器生命周期', () => {
  it('Fastify 关闭时清理自己创建的 interval', async () => {
    vi.useFakeTimers();
    const before = vi.getTimerCount();
    const app = Fastify({ logger: false });
    installTicketSweeper(app);
    await app.ready();

    expect(vi.getTimerCount()).toBe(before + 1);

    await app.close();

    expect(vi.getTimerCount()).toBe(before);
  });

  it('票据兑换记录每分钟清扫一次，清扫失败只记诊断不抛出', async () => {
    vi.useFakeTimers();
    const ledger = createMemorySpeechRunTicketLedger();
    const previous = __setSpeechRunTicketLedgerForTests(ledger);
    const sweep = vi
      .spyOn(ledger, 'sweep')
      .mockRejectedValueOnce(new Error('connection terminated'))
      .mockResolvedValue();
    const app = Fastify({ logger: false });
    try {
      installTicketSweeper(app);
      await app.ready();
      await vi.advanceTimersByTimeAsync(60_000);
      await vi.advanceTimersByTimeAsync(60_000);

      expect(sweep).toHaveBeenCalledTimes(2);
    } finally {
      await app.close();
      __setSpeechRunTicketLedgerForTests(previous);
    }
  });

  it('共享池启用时，关闭 Fastify 同时清理补池 interval', async () => {
    vi.useFakeTimers();
    vi.stubEnv('DF_SPEECH_SONIOX_POOL_RPM', '20');
    vi.stubEnv('DF_SPEECH_SONIOX_API_KEY', 'fixture-key');
    resetServerEnvForTests();
    const before = vi.getTimerCount();
    const app = Fastify({ logger: false });
    installTicketSweeper(app);
    try {
      await app.ready();

      expect(vi.getTimerCount()).toBe(before + 2);
    } finally {
      await app.close();
    }

    expect(vi.getTimerCount()).toBe(before);
  });
});
