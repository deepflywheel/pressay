import { describe, expect, it } from 'vitest';
import {
  projectPaidEntitlement,
  type PaidGrantProjection,
} from '../../src/data-access/paid-entitlement.repository.js';
const date = (day: number) => new Date(Date.UTC(2026, 10, day));
const grant = (
  id: string,
  start: number,
  end: number,
  patch: Partial<PaidGrantProjection> = {},
): PaidGrantProjection => ({
  grant_id: id,
  starts_at: date(start),
  ends_at: date(end),
  adjustment_id: null,
  kind: null,
  effective_at: null,
  reverses_id: null,
  ...patch,
});
describe('可信实收权益投影', () => {
  it('UTC半开区间，不赠送过期服务', () => {
    const rows = [grant('a', 1, 2)];

    expect(projectPaidEntitlement(rows, date(1))).toEqual({
      active: true,
      paidThrough: date(2).toISOString(),
    });
    expect(projectPaidEntitlement(rows, date(2))).toEqual({ active: false, paidThrough: null });
  });
  it('[billing.grant-union] 重叠/连续求并集；间隔后的远期授权不能延长当前 paidThrough', () => {
    const rows = [grant('c', 8, 10), grant('a', 1, 3), grant('b', 2, 5), grant('d', 5, 6)];

    expect(projectPaidEntitlement(rows, date(2)).paidThrough).toBe(date(6).toISOString());
    expect(projectPaidEntitlement(rows, date(7))).toEqual({ active: false, paidThrough: null });
  });
  it('retain不改原期，truncate只影响截断点后，revoke无起点则撤原grant', () => {
    expect(
      projectPaidEntitlement([grant('a', 1, 10, { kind: 'retain' })], date(4)).paidThrough,
    ).toBe(date(10).toISOString());
    const rows = [grant('a', 1, 10, { kind: 'truncate', effective_at: date(5) })];

    expect(projectPaidEntitlement(rows, date(4)).paidThrough).toBe(date(5).toISOString());
    expect(projectPaidEntitlement(rows, date(5)).active).toBe(false);
    expect(projectPaidEntitlement([grant('a', 1, 10, { kind: 'revoke' })], date(4)).active).toBe(
      false,
    );
  });
  it('restore只抵销一个来源，不消除另一笔退款或争议', () => {
    const rows = [
      grant('a', 1, 10, { adjustment_id: 'refund', kind: 'revoke' }),
      grant('a', 1, 10, { adjustment_id: 'restore', kind: 'restore', reverses_id: 'refund' }),
      grant('a', 1, 10, { adjustment_id: 'dispute', kind: 'truncate', effective_at: date(4) }),
    ];

    expect(projectPaidEntitlement(rows, date(3)).paidThrough).toBe(date(4).toISOString());
    expect(projectPaidEntitlement(rows, date(4)).active).toBe(false);
    expect(projectPaidEntitlement(rows.slice(0, 2), date(10)).active).toBe(false);
  });
  it('另一grant的restore不能抵销本grant的撤权', () => {
    const rows = [
      grant('a', 1, 10, { adjustment_id: 'refund', kind: 'revoke' }),
      grant('b', 11, 12, { kind: 'restore', reverses_id: 'refund' }),
    ];

    expect(projectPaidEntitlement(rows, date(3)).active).toBe(false);
  });
});
