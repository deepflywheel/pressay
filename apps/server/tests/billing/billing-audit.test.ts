import { describe, expect, it } from 'vitest';

import { auditSnapshotForAction } from '../../src/data-access/admin.repository.js';

const approvedRefund = {
  environment: 'sandbox',
  businessKey: 'refund:re_fixture',
  operation: 'refund_decision',
  state: 'approved',
  amountMinor: 500,
  effectiveAt: '2026-11-02T00:00:00.000Z',
  reference: 'approval:fixture',
};

describe('Billing 运维审计快照', () => {
  it.each([
    { name: '对象', value: approvedRefund },
    { name: 'JSON 字符串', value: JSON.stringify(approvedRefund) },
    {
      name: '含敏感附加字段的对象',
      value: { ...approvedRefund, secretKey: 'must-not-escape', transcript: 'must-not-escape' },
    },
  ])('从 $name 只读取已批准退款的审计字段', ({ value }) => {
    const snapshot = auditSnapshotForAction('billing_operation', value);

    expect(snapshot).toEqual(approvedRefund);
  });

  it.each([
    {
      name: '未知退款操作',
      action: 'billing_operation',
      value: { ...approvedRefund, operation: 'refund_without_approval' },
    },
    {
      name: '未知环境',
      action: 'billing_operation',
      value: { ...approvedRefund, environment: 'test' },
    },
    {
      name: '无效生效日期',
      action: 'billing_operation',
      value: { ...approvedRefund, effectiveAt: 'not-a-date' },
    },
    { name: '非 Billing 操作', action: 'quota_override_set', value: approvedRefund },
  ])('$name 不产生 Billing 审计快照', ({ action, value }) => {
    expect(auditSnapshotForAction(action, value)).toBeNull();
  });
});
