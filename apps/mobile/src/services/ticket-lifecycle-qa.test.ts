import { SPEECH_FLOW_PROVIDER_SESSION_MAX_MS } from '@pressay/contracts';
import { afterEach, expect, it } from 'vitest';
import { createTicketLifecycleQaProbe } from './ticket-lifecycle-qa';
import { voiceTicketWarmSlot as slot } from './voice-ticket-warm-slot';
import { startTicketLifecycleFixture } from '../../scripts/verification/ios-ticket-lifecycle-fixture.mjs';

afterEach(() => slot.clear());

it('仅接受本机端口，拒绝生产地址、路径和用户信息', () => {
  for (const url of [
    undefined,
    'https://api.pressay.ai',
    'http://127.0.0.1:70000',
    'http://127.0.0.1:9000/path',
    'http://user@127.0.0.1:9000',
  ]) {
    expect(createTicketLifecycleQaProbe(url)).toBeNull();
  }
});

it('真实缓存丢票后累计 8 枚，HTTP 429 经移动端映射得到同一提示', async () => {
  const fixture = await startTicketLifecycleFixture();
  try {
    const probe = createTicketLifecycleQaProbe(fixture.url)!;
    for (let attempt = 0; attempt < 8; attempt += 1) {
      const ticket = await slot.claim(undefined, () => probe.loadTicket());
      expect(ticket).toMatchObject({
        providerGrant: { maxSessionSeconds: SPEECH_FLOW_PROVIDER_SESSION_MAX_MS / 1_000 },
      });
      slot.clear();
    }

    await expect(slot.claim(undefined, () => probe.loadTicket())).rejects.toMatchObject({
      status: 429,
      code: 'rate_limited',
    });
    expect(fixture.evidence.requests.map((entry: { status: number }) => entry.status)).toEqual([
      ...Array(8).fill(200),
      429,
    ]);
    expect(fixture.evidence.errors).toEqual([
      { code: 'rate_limited', status: 429, message: '请求过于频繁，请稍后重试' },
    ]);
  } finally {
    await fixture.close();
  }
});
