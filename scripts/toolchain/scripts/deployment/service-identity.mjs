import { killTimeoutMs } from './in-flight.mjs';

const appKeyPattern = /^DF-A\d{4}$/u;
const tokenPattern = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/u;

function requireToken(value, label) {
  if (!tokenPattern.test(value ?? '')) {
    throw new Error(`${label} 必须是稳定的小写 kebab-case：${value ?? ''}`);
  }
  return value;
}

export function appMachinePrefix(registration) {
  if (!appKeyPattern.test(registration.appKey ?? '')) {
    throw new Error(`${registration.id} 缺少合法 AppKey；必须使用 DF-A####`);
  }
  return `${registration.appKey.toLowerCase()}-${requireToken(
    registration.product,
    `${registration.id}.product`,
  )}`;
}

export function serviceId(registration, process) {
  const unit = requireToken(process.unit ?? process.id, `${registration.id}.${process.id}.unit`);
  return `${appMachinePrefix(registration)}-${unit}`;
}

export function taskId(registration, resource, action) {
  return `${appMachinePrefix(registration)}-${requireToken(
    resource,
    `${registration.id}.resource`,
  )}-${requireToken(action, `${registration.id}.action`)}`;
}

export function validateServiceRegistrations(registrations) {
  const owners = new Map();
  for (const registration of Object.values(registrations)) {
    for (const process of registration.processes ?? []) {
      requireToken(process.id, `${registration.id}.process.id`);
      const id = serviceId(registration, process);
      const previous = owners.get(id);
      if (previous) {
        throw new Error(`service-id 冲突：${id} 同时属于 ${previous} 与 ${registration.id}`);
      }
      owners.set(id, registration.id);
    }
    const policy = registration.inFlightWork;
    if (!policy) continue;
    if (!Array.isArray(policy.carrierProcessIds) || policy.carrierProcessIds.length === 0) {
      throw new Error(`${registration.id}.inFlightWork 必须声明至少一个 carrier`);
    }
    const processIds = new Set((registration.processes ?? []).map((process) => process.id));
    const appNames = new Set(Object.keys(registration.apps ?? {}));
    for (const processId of new Set(policy.carrierProcessIds)) {
      if (!processIds.has(processId)) {
        throw new Error(`${registration.id}.inFlightWork carrier 不存在：${processId}`);
      }
      const process = registration.processes.find((candidate) => candidate.id === processId);
      if (process?.inFlight?.carries !== true) {
        throw new Error(`${registration.id}.${processId} 被登记为 carrier 却未声明承载在途工作`);
      }
    }
    if (
      !policy.drain ||
      !appNames.has(policy.drain.app) ||
      typeof policy.drain.command !== 'string' ||
      policy.drain.command.trim() === '' ||
      !Number.isInteger(policy.drain.timeoutSeconds) ||
      policy.drain.timeoutSeconds < 1
    ) {
      throw new Error(`${registration.id}.inFlightWork 缺少合法排空步骤`);
    }
    const minimumKillTimeout = policy.drain.timeoutSeconds * 1000;
    for (const processId of policy.carrierProcessIds) {
      const process = registration.processes.find((candidate) => candidate.id === processId);
      if (killTimeoutMs(registration, process) <= minimumKillTimeout) {
        throw new Error(
          `${registration.id}.${processId} 由排空预算推导的关停超时必须大于排空命令上限`,
        );
      }
    }
  }
}
