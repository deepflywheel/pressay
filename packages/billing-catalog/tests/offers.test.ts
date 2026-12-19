import { BILLING_OFFER_SCHEMA } from '@pressay/contracts';
import { expect, it } from 'vitest';
import { PRO_OFFERS } from '../src/offers.js';

it('公开 Pro 目录按月付、年付提供两个不同报价，且每项都符合报价契约', () => {
  expect(PRO_OFFERS.map((offer) => offer.interval)).toEqual(['month', 'year']);
  expect(PRO_OFFERS[0].id).not.toBe(PRO_OFFERS[1].id);
  for (const offer of PRO_OFFERS) expect(BILLING_OFFER_SCHEMA.parse(offer)).toEqual(offer);
});
