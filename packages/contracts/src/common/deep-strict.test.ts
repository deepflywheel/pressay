import { describe, expect, it } from 'vitest';
import { z } from 'zod';

import * as contracts from '../index.js';
import { collectObjectPolicies, deepStrict } from './deep-strict.js';

describe('deepStrict', () => {
  it('把嵌套对象层逐层收紧，其余校验保留', () => {
    const schema = z.object({
      quota: z.object({ used: z.number().int().nonnegative() }),
      tags: z.array(z.object({ name: z.string().min(1) })).max(2),
    });
    const strict = deepStrict(schema);

    expect(strict.safeParse({ quota: { used: 1 }, tags: [{ name: 'a' }] }).success).toBe(true);
    // Both top-level and nested fields are rejected, rather than being stripped away like in strip.
    expect(strict.safeParse({ quota: { used: 1 }, tags: [], extra: 1 }).success).toBe(false);
    expect(strict.safeParse({ quota: { used: 1, extra: 1 }, tags: [] }).success).toBe(false);
    expect(strict.safeParse({ quota: { used: 1 }, tags: [{ name: 'a', extra: 1 }] }).success).toBe(
      false,
    );
    // The original validation has not been lost during the reconstruction.
    expect(strict.safeParse({ quota: { used: -1 }, tags: [] }).success).toBe(false);
    expect(
      strict.safeParse({ quota: { used: 1 }, tags: [{ name: 'a' }, { name: 'b' }, { name: 'c' }] })
        .success,
    ).toBe(false);
  });

  it('覆盖判别联合、可空与默认值包装', () => {
    const schema = z.discriminatedUnion('type', [
      z.object({ type: z.literal('a'), inner: z.object({ x: z.number() }).nullable() }),
      z.object({ type: z.literal('b'), items: z.array(z.string()).default([]) }),
    ]);
    const strict = deepStrict(schema);

    expect(strict.safeParse({ type: 'a', inner: { x: 1 } }).success).toBe(true);
    expect(strict.safeParse({ type: 'a', inner: { x: 1, y: 2 } }).success).toBe(false);
    expect(strict.safeParse({ type: 'b', extra: true }).success).toBe(false);
  });

  it('普通联合、record、catch 与 effects 包装同样逐层收紧', () => {
    const schema = z.object({
      // Non-discriminative combination: Both branches must be tightened, and if only one is tightened, it means there is still a leak path.
      either: z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]),
      // Key set not closed mapping: Keys are not affected by strict mode, but the object layer of values still needs to be tightened.
      byLocale: z.record(z.string(), z.object({ label: z.string() })),
      // Both "catch" and "effects" are wrappers that must be penetrated to reach the internal objects.
      tolerant: z.object({ n: z.number() }).catch({ n: 0 }),
      derived: z.object({ raw: z.string() }).transform((value) => value),
      maybe: z.object({ m: z.string() }).optional(),
    });
    const strict = deepStrict(schema);

    const base = {
      either: { a: 'x' },
      byLocale: { 'en-US': { label: 'x' } },
      tolerant: { n: 1 },
      derived: { raw: 'x' },
    };

    expect(strict.safeParse(base).success).toBe(true);
    expect(strict.safeParse({ ...base, either: { a: 'x', leak: 1 } }).success).toBe(false);
    expect(strict.safeParse({ ...base, either: { b: 'x', leak: 1 } }).success).toBe(false);
    expect(
      strict.safeParse({ ...base, byLocale: { 'en-US': { label: 'x', leak: 1 } } }).success,
    ).toBe(false);
    expect(strict.safeParse({ ...base, derived: { raw: 'x', leak: 1 } }).success).toBe(false);
    expect(strict.safeParse({ ...base, maybe: { m: 'x', leak: 1 } }).success).toBe(false);
    // The semantics of the catch clause is "returning to the default value for bad values". After tightening the rules, unknown fields will also trigger the catch clause instead of being passed through.
    expect(strict.parse({ ...base, tolerant: { n: 1, leak: 1 } })).toMatchObject({
      tolerant: { n: 0 },
    });
  });

  it('遇到未覆盖的组合类型抛错而不是静默放过', () => {
    expect(() => deepStrict(z.map(z.string(), z.string()))).toThrow(/未覆盖/);
  });
});

describe('collectObjectPolicies', () => {
  it('穿透 record、catch、optional、union 与数组收集每一层策略', () => {
    const policies = collectObjectPolicies(
      z.object({
        byLocale: z.record(z.string(), z.object({ label: z.string() }).strict()),
        tolerant: z.object({ n: z.number() }).catch({ n: 0 }),
        maybe: z.object({ m: z.string() }).optional(),
        nullableOne: z.object({ k: z.string() }).nullable(),
        withDefault: z.object({ d: z.string() }).default({ d: '' }),
        derived: z.object({ raw: z.string() }).transform((value) => value),
        either: z.union([z.object({ a: z.string() }), z.object({ b: z.string() })]),
        list: z.array(z.object({ item: z.string() })),
      }),
    );
    // Top level 1 + record value 1 + catch/optional/nullable/default/effects each 1 + combined two branches 2 + array element 1.
    expect(policies).toHaveLength(10);
    expect(policies.filter((policy) => policy === 'strict')).toEqual(['strict']);
  });

  it('遍历口径与 deepStrict 一致：未覆盖类型同样抛错而不是漏收一层', () => {
    expect(() => collectObjectPolicies(z.map(z.string(), z.string()))).toThrow(/未覆盖/);
  });
});

/**
 * Directional guard.
 *
 * Request and upstream message strict: Unknown field 400 / invalid_message, schema refers to the privacy enforcement mechanism.
 * Response and downstream messages must not be strict: Unknown fields have been removed from the client side, and new fields have been added on the server side without interruption.
 * Client——Lessons learned from the 0.7 migration window. Here, structural assertions are made for all contract surfaces to prevent any changes from causing issues.
 * `.strict()` Add back to the response side, or relax the request side.
 */
describe('契约方向守卫', () => {
  const endpointContracts = Object.entries(contracts).filter(
    (entry): entry is [string, contracts.EndpointContract<string, z.ZodTypeAny, z.ZodTypeAny>] => {
      const value = entry[1];
      if (!value || typeof value !== 'object') return false;
      const candidate = value as {
        meta?: { key?: unknown };
        request?: unknown;
        response?: unknown;
      };
      return (
        typeof candidate.meta?.key === 'string' &&
        candidate.request instanceof z.ZodType &&
        candidate.response instanceof z.ZodType
      );
    },
  );

  it('契约面已被枚举到', () => {
    // The number of endpoints is consistent with the Surface sets of contracts/api;
    // If this value is 0, it indicates that the filtering logic is incorrect, and the subsequent assertions will be empty.
    expect(endpointContracts.length).toBeGreaterThanOrEqual(20);
  });

  it.each(endpointContracts.map(([name, contract]) => [name, contract] as const))(
    '%s：请求侧全 strict，响应侧无 strict',
    (_name, contract) => {
      const requestPolicies = collectObjectPolicies(contract.request);

      expect(requestPolicies.every((policy) => policy === 'strict')).toBe(true);

      const responsePolicies = collectObjectPolicies(contract.response);

      expect(responsePolicies.filter((policy) => policy === 'strict')).toEqual([]);
    },
  );

  it('实时通道：上行全 strict，下行无 strict', () => {
    const uplink = collectObjectPolicies(contracts.SPEECH_FLOW_CLIENT_MESSAGE_SCHEMA);

    expect(uplink.length).toBeGreaterThan(0);
    expect(uplink.every((policy) => policy === 'strict')).toBe(true);

    const downlink = collectObjectPolicies(contracts.SPEECH_FLOW_SERVER_MESSAGE_SCHEMA);

    expect(downlink.length).toBeGreaterThan(0);
    expect(downlink.filter((policy) => policy === 'strict')).toEqual([]);
  });

  it('统一错误体无 strict', () => {
    expect(
      collectObjectPolicies(contracts.API_ERROR_RESPONSE_SCHEMA).filter((p) => p === 'strict'),
    ).toEqual([]);
  });

  it('响应 schema 现在剥离而不是拒绝未知字段（客户端前向兼容）', () => {
    const parsed = contracts.GET_ME_RESPONSE_SCHEMA.safeParse({
      user: {
        id: '7d1c2e4a-5b6f-4c8d-9e0f-1a2b3c4d5e6f',
        email: 'a@b.co',
        createdAt: '2026-01-01T00:00:00.000Z',
        futureField: '来自更新服务端的新字段',
      },
      preferences: { ...contracts.DEFAULT_MY_PREFERENCES, locale: 'en-US' },
      quota: {
        wordsUsedThisPeriod: 0,
        wordsLimitPerPeriod: null,
        periodEndsAt: '2026-01-08T00:00:00.000Z',
        noticeLevel: 'none',
      },
      stats: { totalRuns: 0, totalWords: 0, secondsSaved: 0, averageWordsPerMinute: 0 },
      entitlement: { source: 'free' },
      futureTopLevel: true,
    });

    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect('futureTopLevel' in parsed.data).toBe(false);
      expect('futureField' in parsed.data.user).toBe(false);
    }
  });
});
