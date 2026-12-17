import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';

const baseId = 'com.deepflywheel.pressay';
const suffixes = new Map([
  ['debug', 'dev'],
  ['productionqa', 'qa'],
  ['developmentplay', 'dev'],
  ['release', ''],
]);

export function launchPlan(args) {
  const { values } = parseArgs({
    args,
    strict: false,
    options: {
      mode: { type: 'string' },
      device: { type: 'string' },
      deviceId: { type: 'string' },
      appId: { type: 'string' },
      appIdSuffix: { type: 'string' },
      interactive: { type: 'boolean', short: 'i' },
    },
  });
  if (values.interactive || values['list-devices'] || values.tasks !== undefined) {
    throw new Error('请用 --mode 和 --device 明确指定构建类型与设备，避免启动错误的应用。');
  }
  const mode = values.mode ?? 'debug';
  const suffix = suffixes.get(mode.toLowerCase());
  if (suffix === undefined) throw new Error(`未知 Android 构建类型：${mode}`);
  const id = suffix ? `${baseId}.${suffix}` : baseId;
  const explicitId = values.appId ?? baseId;
  const explicitSuffix = values.appIdSuffix ?? (explicitId === id ? '' : suffix);
  if ([explicitId, explicitSuffix].filter(Boolean).join('.') !== id) {
    throw new Error(`Android 启动参数与 ${mode} 不匹配，预期包名 ${id}`);
  }
  return {
    id,
    device: values.deviceId ?? values.device,
    args:
      explicitSuffix && values.appIdSuffix === undefined
        ? [...args, '--appIdSuffix', suffix]
        : args,
  };
}

function resumedPackage(dump) {
  return dump.match(
    /(?:topResumedActivity|mResumedActivity)[:=]\s*ActivityRecord\{\S+\s+u\d+\s+([^/\s]+)\//u,
  )?.[1];
}

export async function verifyForeground(serial, expected, readActivities, timeout = 10000) {
  const deadline = Date.now() + timeout;
  for (;;) {
    const actual = resumedPackage(readActivities());
    if (actual === expected) return;
    if (Date.now() >= deadline) {
      throw new Error(`${serial} 前台包名不匹配，预期 ${expected}，实际 ${actual ?? '未知'}`);
    }
    await delay(300);
  }
}
