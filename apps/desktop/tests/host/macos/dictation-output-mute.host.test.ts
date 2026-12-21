import { execFileSync } from 'node:child_process';
import { expect, inject, it } from 'vitest';

it.each([
  ['自动静音后用户快速解除再静音，两次通知都延迟到再次静音后，退出仍保持静音', 'toggle'],
  ['音量归零后切到另一设备，手动调高原设备再归零，切回后退出只恢复另一设备', 'volume'],
  ['未收到通知时轮询发现原设备解除静音，用户再静音并切回后退出仍保持静音', 'polling'],
  ['首次读取失败后写入也失败，切走时停止重试，切回后成功静音并在退出时恢复两台设备', 'retry'],
  ['音量归零失败后用户手动调低，下一次轮询和退出均不覆盖该音量', 'changed-before-retry'],
  ['开始时已有静音或零音量，用户随后解除静音并切回，始终不写这些设备', 'original'],
  ['收到自身静音通知时读取短暂失败，退出仍恢复已静音设备', 'transient-echo'],
  ['系统静音通知晚于下一次轮询，无手动调整时退出仍恢复原音量', 'delayed-echo'],
  ['音量归零尚未生效时立即停止，等待异步静音和恢复生效后退出', 'immediate-stop'],
  ['一台设备恢复失败时仍恢复另一台设备、注销监听并报告失败', 'restore-failure'],
] as const)('macOS %s', (_, scenario) => {
  const result = execFileSync(inject('hostSwiftProbes').outputMute, [scenario], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  expect(result.trim()).toBe(scenario);
});
