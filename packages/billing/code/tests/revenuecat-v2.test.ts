import { createHmac } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import {
  RevenueCatV2Provider,
  RevenueCatProviderError,
  verifyRevenueCatWebhookEnvelope,
  RevenueCatWebhookAuthenticationError,
  RevenueCatWebhookVerificationError,
} from '../src/revenuecat.js';

const projectId = 'proj_example';
const prefix = `/v2/projects/${projectId}`;
const subscription = {
  id: 'sub1',
  customer_id: 'customer1',
  original_customer_id: 'customer1',
  product_id: 'prod1',
  store: 'app_store',
  environment: 'sandbox',
  store_subscription_identifier: '10001',
  ownership: 'purchased',
  current_period_starts_at: 1000,
  current_period_ends_at: 3000,
  ends_at: 3000,
  status: 'active',
  auto_renewal_status: 'will_renew',
  gives_access: true,
  pending_payment: false,
};
const transaction = (id: string, at = 1000) => ({
  id,
  purchased_at: at,
  product_store_identifier: 'example.monthly',
  expiration_date: at + 1000,
  effective_expiration_date: at + 1100,
  revenue_in_local_currency: { gross: 9.99, currency: 'USD' },
});
const product = {
  id: 'prod1',
  app_id: 'app1',
  store_identifier: 'example.monthly',
  type: 'subscription',
};
function fixture(responses: Response[], maxPages?: number) {
  const fetcher = vi.fn<typeof fetch>();
  for (const response of responses) fetcher.mockResolvedValueOnce(response);
  return {
    fetcher,
    provider: new RevenueCatV2Provider({
      projectId,
      secretApiKey: 'private_fixture',
      fetch: fetcher,
      ...(maxPages ? { maxPages } : {}),
    }),
  };
}

describe('RevenueCat V2 bounded observations', () => {
  it('reads the entire transaction history with original store IDs and fixed project origin', async () => {
    const f = fixture([
      Response.json({
        items: [transaction('10001')],
        next_page: `${prefix}/subscriptions/sub1/transactions?starting_after=10001`,
      }),
      Response.json({ items: [transaction('10002', 2000)], next_page: null }),
    ]);
    expect((await f.provider.listTransactions('sub1')).map((row) => row.id)).toEqual([
      '10001',
      '10002',
    ]);
    expect(String(f.fetcher.mock.calls[1]?.[0])).toBe(
      `https://api.revenuecat.com${prefix}/subscriptions/sub1/transactions?starting_after=10001&sort=purchased_at&direction=asc`,
    );
    for (const [, init] of f.fetcher.mock.calls) {
      expect(init?.headers).toEqual({
        Accept: 'application/json',
        Authorization: 'Bearer private_fixture',
      });
      expect(init?.redirect).toBe('error');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
    }
  });

  it('normalizes subscription/product fields without choosing product policy or granting access', async () => {
    const f = fixture([Response.json({ items: [subscription] }), Response.json(product)]);
    expect(await f.provider.listSubscriptions('customer1', 'sandbox')).toEqual([
      { ...subscription, pending_changes: null },
    ]);
    expect(await f.provider.getProduct('prod1')).toEqual({ ...product, subscription: null });
    expect(String(f.fetcher.mock.calls[0]?.[0])).toContain('environment=sandbox');
  });

  it('treats only the first customer 404 as an empty history', async () => {
    const fresh = fixture([new Response('', { status: 404 })]);
    expect(await fresh.provider.listSubscriptions('new', 'sandbox')).toEqual([]);
    for (const method of ['getProduct', 'listTransactions'] as const) {
      await expect(
        fixture([new Response('', { status: 404 })]).provider[method]('missing'),
      ).rejects.toMatchObject({ category: 'rejected' });
    }
    const later = fixture([
      Response.json({
        items: [subscription],
        next_page: `${prefix}/customers/customer1/subscriptions?starting_after=sub1`,
      }),
      new Response('', { status: 404 }),
    ]);
    await expect(later.provider.listSubscriptions('customer1', 'sandbox')).rejects.toThrow(
      RevenueCatProviderError,
    );
  });

  it.each([
    'https://attacker.invalid/steal',
    `https://api.revenuecat.com.evil.invalid${prefix}/subscriptions/sub1/transactions`,
    `/v2/projects/foreign/subscriptions/sub1/transactions`,
    `${prefix}/subscriptions/foreign/transactions`,
    `https://user@api.revenuecat.com${prefix}/subscriptions/sub1/transactions`,
    `${prefix}/subscriptions/sub1/transactions#secret`,
    `${prefix}/subscriptions/sub1/transactions?sort=id`,
  ])('refuses an unsafe next page before sending credentials: %s', async (next_page) => {
    const f = fixture([Response.json({ items: [], next_page })]);
    await expect(f.provider.listTransactions('sub1')).rejects.toThrow(RevenueCatProviderError);
    expect(f.fetcher).toHaveBeenCalledTimes(1);
  });

  it('keeps the requested environment on subsequent pages and rejects switching it', async () => {
    const next = `${prefix}/customers/customer1/subscriptions?starting_after=sub1`;
    const f = fixture([
      Response.json({ items: [subscription], next_page: next }),
      Response.json({ items: [] }),
    ]);
    await f.provider.listSubscriptions('customer1', 'sandbox');
    expect(String(f.fetcher.mock.calls[1]?.[0])).toContain('environment=sandbox');
    const bad = fixture([
      Response.json({ items: [], next_page: `${next}&environment=production` }),
    ]);
    await expect(bad.provider.listSubscriptions('customer1', 'sandbox')).rejects.toThrow(
      RevenueCatProviderError,
    );
    expect(bad.fetcher).toHaveBeenCalledTimes(1);
  });

  it('fails repeated cursors and page budget exhaustion without returning partial rows', async () => {
    const next = `${prefix}/subscriptions/sub1/transactions?starting_after=10001`;
    const repeated = fixture([
      Response.json({ items: [transaction('10001')], next_page: next }),
      Response.json({ items: [], next_page: next }),
    ]);
    await expect(repeated.provider.listTransactions('sub1')).rejects.toThrow(
      RevenueCatProviderError,
    );
    expect(repeated.fetcher).toHaveBeenCalledTimes(2);
    const bounded = fixture([Response.json({ items: [transaction('10001')], next_page: next })], 1);
    await expect(bounded.provider.listTransactions('sub1')).rejects.toThrow(
      RevenueCatProviderError,
    );
    expect(bounded.fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([
    null,
    {},
    { items: null },
    { items: [transaction('', 1000)] },
    { items: [{ ...transaction('10001'), purchased_at: -1 }] },
    {
      items: [
        { ...transaction('10001'), revenue_in_local_currency: { gross: '9.99', currency: 'USD' } },
      ],
    },
  ])('rejects incomplete observations instead of returning an empty history', async (page) => {
    await expect(
      fixture([Response.json(page)]).provider.listTransactions('sub1'),
    ).rejects.toMatchObject({ category: 'invalid_response' });
  });

  it('rejects product response identity substitution', async () => {
    await expect(
      fixture([Response.json({ ...product, id: 'other' })]).provider.getProduct('prod1'),
    ).rejects.toMatchObject({ category: 'invalid_response' });
  });

  it.each([
    [429, 'rate_limited', true],
    [503, 'provider_unavailable', true],
    [401, 'rejected', false],
  ] as const)(
    'keeps HTTP failure %i bounded and classified',
    async (status, category, retryable) => {
      const f = fixture([new Response('sensitive upstream body', { status })]);
      await expect(f.provider.listTransactions('sub1')).rejects.toMatchObject({
        category,
        retryable,
      });
      expect(f.fetcher).toHaveBeenCalledTimes(1);
    },
  );
});

const timestamp = 1_800_000_000;
const options = {
  authorization: 'dedicated_authorization',
  signingSecret: 'dedicated_signing_secret',
  now: () => new Date(timestamp * 1000),
};
function signed(value: unknown, at = timestamp) {
  const rawBody = Buffer.from(JSON.stringify(value));
  return {
    rawBody,
    authorization: options.authorization,
    signature: `t=${at},v1=${createHmac('sha256', options.signingSecret).update(`${at}.`).update(rawBody).digest('hex')}`,
  };
}
const transfer = {
  api_version: '1.0',
  event: {
    id: 'event1',
    type: 'TRANSFER',
    event_timestamp_ms: 1000,
    transferred_from: ['old'],
    transferred_to: ['new'],
  },
};
describe('RevenueCat project webhook envelope', () => {
  it('accepts an authenticated TRANSFER without inventing app/environment and retains digest only', () => {
    const result = verifyRevenueCatWebhookEnvelope(signed(transfer), options);
    expect(result.event).toEqual(transfer.event);
    expect(result.payloadSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(Object.keys(result).sort()).toEqual(['event', 'payloadSha256']);
  });
  it('requires authorization and authentic raw bytes inside the delivery replay window', () => {
    const input = signed(transfer);
    expect(() =>
      verifyRevenueCatWebhookEnvelope({ ...input, authorization: 'wrong' }, options),
    ).toThrow(RevenueCatWebhookAuthenticationError);
    expect(() =>
      verifyRevenueCatWebhookEnvelope(
        { ...input, rawBody: Buffer.concat([input.rawBody, Buffer.from(' ')]) },
        options,
      ),
    ).toThrow(RevenueCatWebhookVerificationError);
    expect(() =>
      verifyRevenueCatWebhookEnvelope(signed(transfer, timestamp - 301), options),
    ).toThrow(RevenueCatWebhookVerificationError);
    expect(() =>
      verifyRevenueCatWebhookEnvelope(signed(transfer, timestamp + 301), options),
    ).toThrow(RevenueCatWebhookVerificationError);
    expect(
      verifyRevenueCatWebhookEnvelope(signed(transfer, timestamp - 300), options).event,
    ).toEqual(transfer.event);
  });
  it.each([
    { event: transfer.event },
    { ...transfer, api_version: '2.0' },
    { ...transfer, event: {} },
    { ...transfer, event: { ...transfer.event, event_timestamp_ms: -1 } },
  ])('rejects malformed envelopes after authenticating them', (body) => {
    expect(() => verifyRevenueCatWebhookEnvelope(signed(body), options)).toThrow(
      RevenueCatWebhookVerificationError,
    );
  });
});
