#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

import { HELPER_PROTOCOL_CASES } from '../../tests/native/protocol/helper-protocol-cases.mjs';
import {
  assertProbeBusyAcknowledgement,
  assertProbeBusyPaste,
  assertProbeTargetReady,
  probeBusyTrace,
  protocolSubject,
  waitForProbeTarget,
} from '../../tests/native/protocol/windows-helper-protocol.mjs';

if (process.platform !== 'win32') throw new Error('windows-helper-probe 只能在 Windows 客机运行');

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const helperRoot =
  process.argv[2] ?? path.resolve(appRoot, '../../artifacts/desktop/native/windows-helper');
const targetScript = path.join(appRoot, 'scripts', 'verification', 'windows-helper-target.ps1');
const windowsArchitecture =
  process.env.PROCESSOR_ARCHITEW6432 ?? process.env.PROCESSOR_ARCHITECTURE ?? process.arch;
const runsArm64 =
  process.env.PRESSAY_WINDOWS_NATIVE_ARM64 === '1' || windowsArchitecture.toLowerCase() === 'arm64';
const architectures = runsArm64
  ? [
      { name: 'arm64', machine: 0xaa64 },
      { name: 'x64', machine: 0x8664 },
    ]
  : [{ name: 'x64', machine: 0x8664 }];

/**
 * Main screen external rectangle, assert the system bar boundary for feeding the Windows real device.
 *
 * Deliberately using the approximate box reported by .NET: The helper will use MonitorFromRect to snap to the actual display.
 * The non-integer scaling allows a one or two pixels difference to perfectly cover this adsorption area and DPI conversion.
 */
const primaryDisplay = readPrimaryDisplay();

for (const architecture of architectures) {
  const binary = path.join(helperRoot, `win-${architecture.name}`, 'pressay-windows-helper.exe');
  assertPe(binary, architecture.machine);
  await verifyHelper(binary, architecture.name);
}

console.log(
  `[pressay] Windows helper 行为门禁通过：${architectures.map(({ name }) => name).join(' + ')}`,
);

function assertPe(binary, expectedMachine) {
  if (!existsSync(binary)) throw new Error(`缺少 Windows helper：${binary}`);
  const bytes = readFileSync(binary);
  const peOffset = bytes.readUInt32LE(0x3c);
  if (
    bytes.toString('ascii', 0, 2) !== 'MZ' ||
    bytes.toString('ascii', peOffset, peOffset + 4) !== 'PE\0\0'
  ) {
    throw new Error(`${binary} 不是有效 PE`);
  }
  const machine = bytes.readUInt16LE(peOffset + 4);
  if (machine !== expectedMachine) {
    throw new Error(`${binary} 架构错误：0x${machine.toString(16)}`);
  }
}

async function verifyHelper(binary, architecture) {
  const keyboard = spawnSync(binary, ['--self-test-keyboard'], {
    encoding: 'utf8',
    timeout: 10_000,
  });
  if (keyboard.status !== 0)
    throw new Error(`${architecture} keyboard self-test 失败：${keyboard.stderr}`);
  const keyboardPayload = JSON.parse(keyboard.stdout.trim());
  if (keyboardPayload?.result?.passed !== true)
    throw new Error(`${architecture} keyboard self-test 未通过`);
  // Residual key elimination (shortcuts monitoring): Individual naming: The passed value may still be true when the field is deleted.
  if (keyboardPayload.result.staleKeyPruning !== true)
    throw new Error(`${architecture} keyboard self-test 未覆盖残留键剔除`);

  const child = spawn(binary, [], { stdio: ['pipe', 'pipe', 'pipe'] });
  const stderr = [];
  const helperLogs = [];
  const exited = new Promise((resolve) => {
    child.once('exit', (code, signal) => resolve({ code, signal }));
    child.once('error', (error) => resolve({ code: null, signal: null, error }));
  });
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => stderr.push(chunk));
  const lines = createInterface({ input: child.stdout });
  const pending = new Map();
  let requestId = 0;
  let helloResolve;
  const hello = new Promise((resolve) => {
    helloResolve = resolve;
  });
  lines.on('line', (line) => {
    const message = JSON.parse(line);
    if (message.type === 'log') helperLogs.push(message.message);
    if (message.type === 'hello') helloResolve(message);
    if (message.type !== 'result') return;
    const waiter = pending.get(message.id);
    if (!waiter) return;
    pending.delete(message.id);
    if (message.ok) waiter.resolve(message.data);
    else waiter.reject(new Error(message.error));
  });

  const request = (command, payload = {}) =>
    new Promise((resolve, reject) => {
      const id = `${architecture}-${String(++requestId)}`;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`${command} 超时`));
      }, 10_000);
      pending.set(id, {
        resolve(value) {
          clearTimeout(timer);
          resolve(value);
        },
        reject(error) {
          clearTimeout(timer);
          reject(error);
        },
      });
      child.stdin.write(`${JSON.stringify({ id, cmd: command, ...payload })}\n`);
    });

  let failure;
  try {
    const helloPayload = await withTimeout(
      Promise.race([
        hello,
        exited.then(({ code, signal, error }) => {
          throw new Error(
            `${architecture} helper 在 hello 前退出：code=${code} signal=${signal} ${stderr.join('')}`,
            { cause: error },
          );
        }),
      ]),
      10_000,
      'hello',
    );
    if (helloPayload.platform !== 'windows') throw new Error('helper hello 平台错误');
    const ping = await request('ping');
    if (ping.pong !== true) throw new Error('ping 没有返回 pong');
    if (ping.commandApartment !== 'MTA' || ping.clipboardApartment !== 'STA') {
      throw new Error(`${architecture} UIA 与剪贴板线程归属错误：${JSON.stringify(ping)}`);
    }
    const permissions = await request('permissions');
    if (permissions.accessibility !== true) throw new Error('Windows accessibility 应为 true');
    const watch = await request('watch-keys');
    const watching = await request('permissions');
    if (watch.running !== true || watching.keyMonitorRunning !== true)
      throw new Error('键盘监听未启动');
    await request('configure-key-monitor', { capturedBindings: [['RightAlt', 'Space']] });
    await request('set-key-capture-mode', { enabled: true });
    await request('set-key-capture-mode', { enabled: false });
    await request('reset-keys');
    await request('stop-keys');
    if ((await request('permissions')).keyMonitorRunning !== false)
      throw new Error('键盘监听未停止');
    const missing = await request('anchor-bounds', { pid: 2_000_000_000 });
    if (missing.found !== false) throw new Error('不存在的 pid 仍返回了锚点');

    // Shared Contract First Run: It only performs read-only queries and injection protection against targets, without changing the host state.
    await runProtocolContract(request, architecture);
    await verifySystemBar(request, architecture);

    await verifyInsertion(request, architecture, helperLogs);
    await verifyBusyTargetInsertion(request, architecture, helperLogs);
  } catch (error) {
    failure = error;
  }
  child.stdin.end();
  try {
    const result = await withTimeout(exited, 5_000, 'helper exit');
    if (result.code !== 0 || result.signal || result.error) {
      throw new Error(
        `${architecture} helper 异常退出：code=${result.code} signal=${result.signal} ${stderr.join('')}`,
        { cause: result.error },
      );
    }
  } catch (error) {
    child.kill();
    await withTimeout(exited, 5_000, 'helper termination').catch(() => {});
    failure = failure ? new AggregateError([failure, error], 'helper 验证与退出均失败') : error;
  }
  if (failure) throw failure;
}

async function runProtocolContract(request, architecture) {
  const subject = protocolSubject(request);
  for (const contractCase of HELPER_PROTOCOL_CASES) {
    try {
      await contractCase.run(subject);
    } catch (error) {
      throw new Error(
        `${architecture} 违反 helper 协议契约「${contractCase.name}」：${error.message}`,
        { cause: error },
      );
    }
  }
  console.log(
    `[pressay] ${architecture} 共享协议契约 ${HELPER_PROTOCOL_CASES.length} 条全部通过。`,
  );
}

/**
 * Geometric boundaries of the system bar on the Windows real device.
 *
 * The runner's neutral contract has verified the boolean conclusion, specification continuity, and idempotence of repeated subscriptions; hence, the real main screen is used again.
 * Assert that the upper edge of the taskbar does not exceed the boundary, to catch implementation errors where only the main screen taskbar is considered, or DPI causes incorrect screen selection.
 */
async function verifySystemBar(request, architecture) {
  const bar = await request('watch-system-bar', primaryDisplay);
  if (typeof bar.occupied !== 'boolean') {
    throw new Error(`${architecture} watch-system-bar 没有给出布尔结论`);
  }
  const again = await request('watch-system-bar', primaryDisplay);
  if (again.occupied !== bar.occupied || again.top !== bar.top) {
    throw new Error(
      `${architecture} 重复订阅不幂等：${JSON.stringify(bar)} → ${JSON.stringify(again)}`,
    );
  }
  if (bar.occupied) {
    const bottom = primaryDisplay.y + primaryDisplay.height;
    if (!Number.isFinite(bar.top)) {
      throw new Error(`${architecture} 在场任务栏的上沿不是有限数：${String(bar.top)}`);
    }
    if (bar.top <= primaryDisplay.y || bar.top > bottom) {
      throw new Error(
        `${architecture} 任务栏上沿落在主屏之外：top=${bar.top} ` +
          `屏=${primaryDisplay.y}..${bottom}`,
      );
    }
  }
  console.log(
    `[pressay] ${architecture} 系统栏：occupied=${bar.occupied} top=${bar.top ?? '(未给出)'}` +
      `（屏 ${primaryDisplay.x},${primaryDisplay.y} ` +
      `${primaryDisplay.width}x${primaryDisplay.height}）`,
  );
}

/**
 * Main screen rectangle read in physical pixels: helper's `watch-system-bar` and `anchor-bounds` are from the same source.
 * What is received are physical pixels (processed on the Electron side first `dipToScreenRect` and then passed on).
 * PowerShell processes do not automatically detect DPI by default, and `Screen.PrimaryScreen.Bounds` will be virtualized by the system.
 * Logical pixel—250% reduced, the 1952-high screen is read as 781, the physically along 1832 returned by the helper
 * "Fall outside the screen." First, declare this process as DPI-aware, then take a rectangle, and only compare the two sides within the same coordinate system.
 */
function readPrimaryDisplay() {
  const probe = spawnSync(
    'powershell.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-Command',
      "Add-Type -TypeDefinition 'using System.Runtime.InteropServices;" +
        'public static class PressayDpi{[DllImport("user32.dll")]' +
        "public static extern bool SetProcessDPIAware();}';" +
        '[void][PressayDpi]::SetProcessDPIAware();' +
        'Add-Type -AssemblyName System.Windows.Forms;' +
        '$b=[System.Windows.Forms.Screen]::PrimaryScreen.Bounds;' +
        '"$($b.X) $($b.Y) $($b.Width) $($b.Height)"',
    ],
    { encoding: 'utf8' },
  );
  if (probe.status !== 0) throw new Error(`读取主屏矩形失败：${probe.stderr}`);
  const [x, y, width, height] = probe.stdout.trim().split(/\s+/u).map(Number);
  if (![x, y, width, height].every(Number.isFinite) || width <= 0 || height <= 0) {
    throw new Error(`主屏矩形不可用：${probe.stdout}`);
  }
  return { x, y, width, height };
}

async function verifyInsertion(request, architecture, helperLogs) {
  const nonce = `${process.pid}-${Date.now()}`;
  const marker = `Pressay Windows injection ${nonce}`;
  const readyPath = path.join(process.env.TEMP, `pressay-ready-${nonce}.txt`);
  const resultPath = path.join(process.env.TEMP, `pressay-result-${nonce}.json`);
  const target = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-STA',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      targetScript,
      '-Marker',
      marker,
      '-ReadyPath',
      readyPath,
      '-ResultPath',
      resultPath,
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  try {
    await waitForProbeTarget(target, readyPath, '注入目标就绪');
    const context = await request('context');
    assertProbeTargetReady(context, target.pid);
    const input = await request('dictation-context', {
      phase: 'input',
      expectedTargetId: context.focusTargetId,
    });
    if (input.context?.input?.before !== 'Pressay input context fixture') {
      const after = await request('context');
      const observed = input.context?.input;
      // The focus may have left the test window; only records that the shape matches the fixed sample, without bringing out any other windows.
      throw new Error(
        `${architecture} 真实输入框旁证不正确：${JSON.stringify({
          targetOwned: context.focusTargetId.startsWith(`${target.pid}:`),
          focusStable: after.focusTargetId === context.focusTargetId,
          contextBound: input.focusTargetId === context.focusTargetId,
          inputPresent: observed !== undefined,
          lengths: ['before', 'selected', 'after'].map((key) => observed?.[key]?.length ?? null),
          fixtureSelected: observed?.selected === 'Pressay input context fixture',
          fixtureAfter: observed?.after === 'Pressay input context fixture',
          helperLogs,
        })}`,
      );
    }
    const visible = await request('dictation-context', {
      phase: 'visible',
      expectedTargetId: context.focusTargetId,
    });
    if (!visible.context?.visibleText?.includes('Pressay input context fixture'))
      throw new Error('真实可见文字未被采集');

    const field = await request('field-context', { expectedTargetId: context.focusTargetId });
    if (
      field.readable !== true ||
      !field.fullFieldContent?.includes('Pressay input context fixture')
    ) {
      throw new Error(`${architecture} 已绑定控件的观察快照不可读：${String(field.reason)}`);
    }
    const expired = await request('insert-text', {
      text: 'late-paste',
      expectedTargetId: context.focusTargetId,
      deadlineMs: Date.now() - 1,
    });
    if (expired.inserted !== false || expired.reason !== 'clipboard_protected')
      throw new Error(`${architecture} 过期请求仍取得粘贴许可`);
    const inserted = await request('insert-text', {
      text: marker,
      expectedTargetId: context.focusTargetId,
      captureObservationTarget: true,
    });
    if (inserted.inserted !== true) {
      // Reading wait and the reader bringing out the result: distinguish whether the target has not come to pick, or the process that comes to pick is not the foreground during pasting.
      throw new Error(
        `${architecture} 真实注入失败：${JSON.stringify(inserted)} logs=${helperLogs.join(',')}`,
      );
    }
    if (inserted.observationTargetId !== context.focusTargetId) {
      throw new Error(`${architecture} 注入未返回实际目标控件身份`);
    }
    await waitFor(() => existsSync(resultPath), 10_000, '注入结果');
    const result = await readJsonWhenSettled(resultPath, 10_000, '注入结果读取');
    if (!result.text.includes(marker)) throw new Error(`${architecture} 目标没有收到标记文本`);
    if (result.clipboardAfter !== result.clipboardBefore) {
      throw new Error(
        `${architecture} 注入后没有恢复剪贴板：${JSON.stringify(result)} logs=${helperLogs.join(',')}`,
      );
    }
  } finally {
    await stopProbeTarget(target);
    rmSync(readyPath, { force: true });
    rmSync(resultPath, { force: true });
  }
}

/**
 * Target is busy: Ctrl+V is processed after a 2-second wait in the target interface thread.
 * The implementation of fixed delay restoration is presented here by pasting the original clipboard and reporting success. The restoration will be carried out when targets such as delayed rendering actually arrive, and the details will be written in this round of text.
 * The waiting time must be shorter than the reading timeout of the helper (TextInjector.ReadTimeoutMs, 3 seconds); otherwise, the test will be downgraded due to timeout.
 */
async function verifyBusyTargetInsertion(request, architecture, helperLogs) {
  const nonce = `${process.pid}-${Date.now()}`;
  const marker = `Pressay Windows busy target ${nonce}`;
  const readyPath = path.join(process.env.TEMP, `pressay-busy-ready-${nonce}.txt`);
  const resultPath = path.join(process.env.TEMP, `pressay-busy-result-${nonce}.json`);
  const busyPath = path.join(process.env.TEMP, `pressay-busy-now-${nonce}.txt`);
  const tracePath = `${busyPath}.trace`;
  const target = spawn(
    'powershell.exe',
    [
      '-NoProfile',
      '-STA',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      targetScript,
      '-Marker',
      marker,
      '-ReadyPath',
      readyPath,
      '-ResultPath',
      resultPath,
      '-BusyPath',
      busyPath,
      '-TraceDelayMs',
      '1500',
    ],
    { stdio: ['ignore', 'ignore', 'inherit'] },
  );
  try {
    await waitForProbeTarget(target, readyPath, '忙碌目标就绪');
    const context = await request('context');
    assertProbeTargetReady(context, target.pid);
    writeFileSync(busyPath, 'busy');
    // ACK is written by the target interface thread before blocking; no further UIA queries will be made waiting for that thread.
    const busy = await readJsonWhenSettled(busyPath, 5_000, '忙碌目标进入阻塞');
    assertProbeBusyAcknowledgement(busy, target.pid);
    const inserted = await request('insert-text', { text: marker });
    if (inserted.inserted !== true) {
      const after = await request('context');
      let busyState = null;
      try {
        writeFileSync(tracePath, 'collect');
        busyState = await readJsonWhenSettled(tracePath, 5_000, '忙碌目标诊断');
      } catch {
        /* Diagnostic failure must preserve the original injection failure. */
      }
      throw new Error(
        `${architecture} 目标正忙时注入被判失败：${JSON.stringify(inserted)} ` +
          `targetOwned=${after.appPid === target.pid} focusStable=${after.focusTargetId === context.focusTargetId} ` +
          `busyState=${JSON.stringify(probeBusyTrace(busyState, target.pid))} logs=${helperLogs.join(',')}`,
      );
    }
    const deliveredTrace = await readJsonWhenSettled(
      busyPath,
      5_000,
      '忙目标实际消息时序',
      (trace) => typeof trace.readCompletedMs === 'number',
    );
    assertProbeBusyPaste(deliveredTrace, target.pid);
    console.log(`[pressay] ${architecture} 忙目标读取等待 ${inserted.readWaitMs}ms`);
    await waitFor(() => existsSync(resultPath), 10_000, '忙碌目标注入结果');
    const result = await readJsonWhenSettled(resultPath, 10_000, '忙碌目标注入结果读取');
    if (!result.text.includes(marker) || result.text.includes(result.clipboardBefore)) {
      throw new Error(
        `${architecture} 目标正忙时没有写入本轮正文（粘出原剪贴板或未写入）：${JSON.stringify(result)}`,
      );
    }
    if (result.clipboardAfter !== result.clipboardBefore) {
      throw new Error(
        `${architecture} 目标正忙时注入后没有恢复剪贴板：${JSON.stringify(result)} logs=${helperLogs.join(',')}`,
      );
    }
  } finally {
    await stopProbeTarget(target);
    rmSync(readyPath, { force: true });
    rmSync(resultPath, { force: true });
    rmSync(busyPath, { force: true });
    rmSync(tracePath, { force: true });
  }
}

// The result file has been written on Windows, but the writer may still hold an exclusive handle (EBUSY), or the JSON has not been fully written.
// The existence of the file does not mean it is readable. Within the time limit, both read failure and parsing failure should be treated as "not ready" and retried.
async function readJsonWhenSettled(path, timeoutMs, label, ready = () => true) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() < deadline) {
    try {
      const value = JSON.parse(readFileSync(path, 'utf8').replace(/^\uFEFF/u, ''));
      if (!ready(value)) throw new Error('状态尚未就绪');
      return value;
    } catch (error) {
      lastError = error;
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
  throw new Error(`${label}超时：${lastError}`);
}

async function waitFor(predicate, timeoutMs, label) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`${label}超时`);
}

async function withTimeout(promise, timeoutMs, label) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(`${label}超时`)), timeoutMs);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function stopProbeTarget(target) {
  if (target.exitCode !== null || target.signalCode !== null) return;
  const exited = new Promise((resolve) => target.once('exit', resolve));
  target.kill();
  await withTimeout(exited, 5_000, 'probe target exit');
}
