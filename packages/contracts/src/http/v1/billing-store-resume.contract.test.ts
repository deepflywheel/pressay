import { expect, it } from 'vitest';
import {
  BILLING_STORE_CONTEXT_SCHEMA,
  BILLING_STORE_PURCHASE_VIEW_SCHEMA,
} from '../../common/billing.js';
import { CREATE_BILLING_STORE_PURCHASE_OUTCOME_REQUEST_SCHEMA } from './billing-store-orders.contract.js';
it('[billing.store-resume-context] 可选继续保留旧的响应并验证固定产品和尝试特性', () => {
  const id = 'a60c748b-6700-4f06-9132-0ae23251aa1d';
  const schema = BILLING_STORE_CONTEXT_SCHEMA.shape.resumablePurchase;

  expect(schema.parse(undefined)).toBeUndefined();
  expect(schema.parse({ id, productId: 'monthly', basePlanId: null })).toEqual({
    id,
    productId: 'monthly',
    basePlanId: null,
  });
  expect(schema.safeParse({ id: 'invalid', productId: 'monthly', basePlanId: null }).success).toBe(
    false,
  );
  expect(BILLING_STORE_PURCHASE_VIEW_SCHEMA.shape.attemptId.safeParse('invalid').success).toBe(
    false,
  );
  expect(
    CREATE_BILLING_STORE_PURCHASE_OUTCOME_REQUEST_SCHEMA.parse({
      params: { orderId: id },
      body: { outcome: 'resume' },
    }).body.outcome,
  ).toBe('resume');
  expect(
    CREATE_BILLING_STORE_PURCHASE_OUTCOME_REQUEST_SCHEMA.safeParse({
      params: { orderId: id },
      body: { outcome: 'cancelled', attemptId: 'invalid' },
    }).success,
  ).toBe(false);
});
