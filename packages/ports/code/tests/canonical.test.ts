import { describe, expect, it } from 'vitest';
import {
  PORT_SLOT_API,
  PORT_SLOT_DATABASE,
  PORT_SLOT_WEB,
  canonicalPort,
  companyPort,
} from '../src/canonical.js';

describe('canonicalPort', () => {
  it('按公式派生产品规范端口', () => {
    expect(canonicalPort('DF-A0001', PORT_SLOT_API)).toBe(10_010);
    expect(canonicalPort('DF-A0001', PORT_SLOT_WEB)).toBe(10_011);
    expect(canonicalPort('DF-A0006', PORT_SLOT_DATABASE)).toBe(10_063);
    expect(canonicalPort('DF-A1000', PORT_SLOT_API)).toBe(20_000);
    expect(canonicalPort('DF-A1999', 9)).toBe(29_999);
  });

  it('拒绝越界与非法 AppKey', () => {
    expect(() => canonicalPort('DF-A0000', PORT_SLOT_API)).toThrow();
    expect(() => canonicalPort('DF-A2000', PORT_SLOT_API)).toThrow();
    expect(() => canonicalPort('DF-A1', PORT_SLOT_API)).toThrow();
    expect(() => canonicalPort('DF', PORT_SLOT_API)).toThrow();
    expect(() => canonicalPort('example-product', PORT_SLOT_API)).toThrow();
  });

  it('拒绝非法末位', () => {
    expect(() => canonicalPort('DF-A0001', 10 as never)).toThrow();
    expect(() => canonicalPort('DF-A0001', -1 as never)).toThrow();
  });
});

describe('companyPort', () => {
  it('公司级块使用 10000–10009', () => {
    expect(companyPort(PORT_SLOT_WEB)).toBe(10_001);
    expect(companyPort(9)).toBe(10_009);
  });

  it('拒绝非法末位', () => {
    expect(() => companyPort(10 as never)).toThrow();
  });
});
