import { existsSync } from 'node:fs';

/**
 * Machine criterion for declared in-transit work (the release procedure「Empty」).
 *
 * Per-process `inFlight: { carries, drainBudgetMs?, evidence? }`:
 * `carries` Required Boolean; absence results in invalid registration, no default value.
 * The default empty budget for the hosting process is set to the company's default value, and deployment is failed beyond the upper limit.
 * Shutdown timeout is derived from the budget; non-loading processes have a fixed timeout of 8 seconds.
 * `evidence` is the path to the behavior test case file; it must exist upon registration.
 */
export const DEFAULT_DRAIN_BUDGET_MS = 30_000;
export const MAX_DRAIN_BUDGET_MS = 120_000;
export const DRAIN_GRACE_MS = 2_000;
export const NON_CARRIER_KILL_TIMEOUT_MS = 8_000;

function label(registration, process) {
  return `${registration.id}.${process.id}`;
}

export function drainBudgetMs(registration, process) {
  const declaration = process.inFlight;
  if (!declaration || typeof declaration.carries !== 'boolean') {
    throw new Error(`${label(registration, process)} 缺少在途工作声明 inFlight.carries`);
  }
  if (!declaration.carries) {
    if (declaration.drainBudgetMs !== undefined) {
      throw new Error(`${label(registration, process)} 声明不承载在途工作，不得给出 drainBudgetMs`);
    }
    return null;
  }
  const budget = declaration.drainBudgetMs ?? DEFAULT_DRAIN_BUDGET_MS;
  if (!Number.isInteger(budget) || budget <= 0 || budget > MAX_DRAIN_BUDGET_MS) {
    throw new Error(
      `${label(registration, process)} 排空预算必须是 (0, ${MAX_DRAIN_BUDGET_MS}] 内的整数毫秒：${budget}`,
    );
  }
  return budget;
}

export function killTimeoutMs(registration, process) {
  const budget = drainBudgetMs(registration, process);
  return budget === null ? NON_CARRIER_KILL_TIMEOUT_MS : budget + DRAIN_GRACE_MS;
}

export function validateInFlightDeclarations(registrations) {
  for (const registration of Object.values(registrations)) {
    for (const process of registration.processes ?? []) {
      drainBudgetMs(registration, process);
      const evidence = process.inFlight.evidence;
      if (evidence === undefined) continue;
      if (!process.inFlight.carries) {
        throw new Error(`${label(registration, process)} 声明不承载在途工作，不得登记 evidence`);
      }
      if (typeof evidence !== 'string' || !existsSync(evidence)) {
        throw new Error(`${label(registration, process)} 登记的在途行为证据不存在：${evidence}`);
      }
    }
  }
}
