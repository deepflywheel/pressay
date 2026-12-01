/**
 * 规范端口纯派生：foundations/ports/allocation.md 的公式投影。
 * 本文件浏览器安全，不得引入任何 Node 内置模块。
 */

export const PORT_SLOT_API = 0;
export const PORT_SLOT_WEB = 1;
export const PORT_SLOT_ADMIN = 2;
export const PORT_SLOT_DATABASE = 3;
export const PORT_SLOT_DESKTOP = 4;
export const PORT_SLOT_MOBILE = 5;
export const PORT_SLOT_EXTENSION = 6;
export const PORT_SLOT_DEVTOOLS = 7;

export type PortSlot = 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

const APP_KEY_PATTERN = /^DF-A(\d{4})$/;
const MIN_APP_NUMBER = 1;
const MAX_APP_NUMBER = 1999;
const COMPANY_BASE = 10_000;

/** 产品规范端口：`DF-A0001`–`DF-A1999` 的 `10000 + N × 10` 加服务末位。 */
export function canonicalPort(appKey: string, slot: PortSlot): number {
  assertPortSlot(slot);
  const match = APP_KEY_PATTERN.exec(appKey);
  if (!match) {
    throw new Error(`无效 AppKey：${appKey}（期望 DF-A0001–DF-A1999）`);
  }
  const appNumber = Number(match[1]);
  if (appNumber < MIN_APP_NUMBER || appNumber > MAX_APP_NUMBER) {
    throw new Error(`AppKey 编号超出可分配范围：${appKey}（允许 ${MIN_APP_NUMBER}–${MAX_APP_NUMBER}）`);
  }
  return COMPANY_BASE + appNumber * 10 + slot;
}

/** 公司级服务规范端口：`10000–10009` 块加服务末位，不对应任何 AppKey。 */
export function companyPort(slot: PortSlot): number {
  assertPortSlot(slot);
  return COMPANY_BASE + slot;
}

function assertPortSlot(slot: number): asserts slot is PortSlot {
  if (!Number.isInteger(slot) || slot < 0 || slot > 9) {
    throw new Error(`无效服务末位：${slot}（允许 0–9）`);
  }
}
