#!/usr/bin/env node
/**
 * Wire break drill: Manually creating a backend or network interruption while you are speaking.
 * Check whether the desktop version continues, truncates, or delivers the original text according to the control panel. Only used on the development machine, and only for the development server.
 *
 * Two modes:
 * - server (default): Sends a SIGTERM signal to the Pressay Server listening on the dev port. The server exits after fulfilling its ongoing work obligations.
 *   Wait for N seconds, then touch the entry file to let `tsx watch` run again. This simulates a "server restart": the text channel is disconnected, but the recognition stream continues.
 * wifi: Turn off Wi-Fi for X0 seconds before turning it back on. This simulates a "whole machine disconnected from the network": both the text channel and the recognition stream are disconnected simultaneously.
 *
 * Usage:
 *   node scripts/qa/simulate-outage.mjs                 # server mode, 8 seconds
 *   node scripts/qa/simulate-outage.mjs --seconds 12
 *   node scripts/qa/simulate-outage.mjs --mode wifi --seconds 6
 *   node scripts/qa/simulate-outage.mjs --dry-run       # Report the planned actions only.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const pressayRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const serverEntry = path.join(pressayRoot, 'apps', 'server', 'src', 'main.ts');
const DEFAULT_PORT = 10040;
const MAX_SECONDS = 60;

const args = parseArgs(process.argv.slice(2));
const mode = args.mode ?? 'server';
const seconds = Number(args.seconds ?? 8);
const port = Number(args.port ?? DEFAULT_PORT);
const dryRun = Boolean(args['dry-run']);

if (!['server', 'wifi'].includes(mode)) fail(`未知模式：${mode}（只有 server 与 wifi）`);
if (!Number.isFinite(seconds) || seconds <= 0 || seconds > MAX_SECONDS) {
  fail(`--seconds 必须在 1 到 ${MAX_SECONDS} 之间`);
}

const startedAt = Date.now();
const log = (message) => {
  const elapsed = ((Date.now() - startedAt) / 1000).toFixed(1).padStart(5);
  process.stdout.write(`[+${elapsed}s] ${message}\n`);
};

if (mode === 'server') await serverOutage();
else await wifiOutage();

async function serverOutage() {
  const pid = findListener(port);
  if (!pid) {
    fail(
      `端口 ${port} 没有监听者。先确认 Docker 已启动、\`pnpm db:start\` 成功，` +
        '再用根命令 `pnpm run pressay:dev:server` 起开发服务端。',
    );
  }
  const command = processCommand(pid);
  if (!/src\/main\.ts|dist\/main\.js/.test(command)) {
    fail(`端口 ${port} 的监听者不像 Pressay Server（pid ${pid}）：${command}`);
  }
  log(`Pressay Server pid ${pid} 正在监听 ${port}`);
  if (dryRun) {
    log(
      `dry-run：将发送 SIGTERM，等 ${seconds} 秒，再 touch ${path.relative(pressayRoot, serverEntry)} 触发 tsx watch 重跑`,
    );
    return;
  }
  log('现在开始口述；3 秒后发送 SIGTERM');
  await sleep(3000);
  process.kill(pid, 'SIGTERM');
  log('已发送 SIGTERM：服务端拒绝新握手，在途 run 以可重试错误收尾，随后退出');
  const closedAt = await waitFor(() => !findListener(port), 15_000);
  if (!closedAt) fail('服务端 15 秒内没有释放端口，放弃');
  log(`端口已关闭；保持中断 ${seconds} 秒（桌面端此时应在退避重连）`);
  await sleep(seconds * 1000);
  const now = new Date();
  fs.utimesSync(serverEntry, now, now);
  log('已 touch 入口文件，tsx watch 应显示 Rerunning');
  const backAt = await waitFor(() => Boolean(findListener(port)), 60_000);
  if (!backAt) fail('服务端 60 秒内没有重新监听；请看运行 pressay:dev:server 的终端');
  log(
    `服务端已回来，实际中断 ${((backAt - closedAt) / 1000).toFixed(1)} 秒。看胶囊是否照常整理、通知窗有没有多余提示`,
  );
}

async function wifiOutage() {
  const device = wifiDevice();
  if (!device) fail('没有找到 Wi-Fi 接口（networksetup -listallhardwareports）');
  const power = airportPower(device);
  if (power !== 'On') fail(`Wi-Fi（${device}）当前不是开启状态：${power}`);
  log(`Wi-Fi 接口 ${device} 已开启`);
  if (dryRun) {
    log(`dry-run：将关闭 Wi-Fi ${seconds} 秒再打开`);
    return;
  }
  log('现在开始口述；3 秒后关闭 Wi-Fi');
  await sleep(3000);
  setAirportPower(device, 'off');
  const offAt = Date.now();
  log(`Wi-Fi 已关闭：文本通道与识别流同时断；保持 ${seconds} 秒`);
  await sleep(seconds * 1000);
  setAirportPower(device, 'on');
  log('Wi-Fi 已打开，等待重新连上');
  const backAt = await waitFor(
    () => canConnect('127.0.0.1', port) && airportPower(device) === 'On',
    60_000,
  );
  if (!backAt) fail('60 秒内没有恢复到可用状态');
  log(
    `网络已回来，实际中断 ${((backAt - offAt) / 1000).toFixed(1)} 秒。超过 5 秒应出现「正在重连」，接上后应有「断了一下」回执`,
  );
}

function findListener(listenPort) {
  const result = spawnSync('lsof', ['-nP', `-iTCP:${listenPort}`, '-sTCP:LISTEN', '-t'], {
    encoding: 'utf8',
  });
  const pids = result.stdout
    .split('\n')
    .map((line) => Number(line.trim()))
    .filter((pid) => pid > 0);
  return pids[0] ?? null;
}

function processCommand(pid) {
  return execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' }).trim();
}

function wifiDevice() {
  const output = execFileSync('networksetup', ['-listallhardwareports'], { encoding: 'utf8' });
  const match = output.match(/Hardware Port: Wi-Fi\nDevice: (\w+)/u);
  return match?.[1] ?? null;
}

function airportPower(device) {
  const output = execFileSync('networksetup', ['-getairportpower', device], { encoding: 'utf8' });
  return output.trim().split(': ').at(-1) ?? 'unknown';
}

function setAirportPower(device, state) {
  execFileSync('networksetup', ['-setairportpower', device, state]);
}

function canConnect(host, targetPort) {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port: targetPort, timeout: 500 });
    socket.once('connect', () => {
      socket.destroy();
      resolve(true);
    });
    socket.once('error', () => resolve(false));
    socket.once('timeout', () => {
      socket.destroy();
      resolve(false);
    });
  });
}

/** Poll until the condition is met, return the moment the condition is met; return null if timeout. The condition can be synchronous or asynchronous. */
async function waitFor(condition, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await condition()) return Date.now();
    await sleep(250);
  }
  return null;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function parseArgs(argv) {
  const parsed = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (!token.startsWith('--')) fail(`无法识别的参数：${token}`);
    const key = token.slice(2);
    const next = argv[index + 1];
    if (next !== undefined && !next.startsWith('--')) {
      parsed[key] = next;
      index += 1;
    } else {
      parsed[key] = true;
    }
  }
  return parsed;
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}
