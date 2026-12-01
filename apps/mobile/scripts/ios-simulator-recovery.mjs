import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { assertOwnedSimulatorUdid, ownedSimulatorCleanupCommands } from './ios-xctest-control.mjs';

const entry = fileURLToPath(import.meta.url);

export function watchOwnedSimulator(udid, { lockPath } = {}) {
  const child = spawn(process.execPath, [entry, assertOwnedSimulatorUdid(udid), lockPath ?? ''], {
    detached: true,
    stdio: ['pipe', 'ignore', 'inherit'],
  });
  child.on('error', (error) => console.error(`[pressay] 无法启动模拟器回收进程：${error.message}`));
  child.stdin.on('error', () => {});
  child.unref();
  if (!child.pid) throw new Error('无法登记临时 iOS 模拟器的补救清理');
  return () => child.stdin.end('released');
}

function simulatorExists(udid) {
  const report = execFileSync('xcrun', ['simctl', 'list', 'devices', '--json'], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  return Object.values(JSON.parse(report).devices)
    .flat()
    .some((device) => device.udid === udid);
}

export function assertSimulatorRemoved(udid) {
  if (simulatorExists(udid)) throw new Error(`临时 iOS 模拟器仍存在：${udid}`);
}

function recoverSimulator(udid) {
  const commands = ownedSimulatorCleanupCommands(udid);
  if (!simulatorExists(udid)) return;
  try {
    execFileSync('xcrun', commands[0], { stdio: 'ignore', timeout: 30_000 });
  } catch {
    // The device has been closed, and shutdown, delete, and subsequent verification by UDID are the criteria for recycling.
  }
  execFileSync('xcrun', commands[1], { stdio: 'ignore', timeout: 30_000 });
  assertSimulatorRemoved(udid);
}

async function main() {
  const udid = assertOwnedSimulatorUdid(process.argv[2]);
  const lockPath = process.argv[3];
  if (process.argv[4] === '--recover') {
    recoverSimulator(udid);
    return;
  }

  // The kernel closes the pipeline when the initiator exits, and the independent process remedies based on the UDID it owns in this round.
  let released = '';
  for await (const data of process.stdin) released += data.toString();
  if (released === 'released') return;
  if (lockPath) {
    execFileSync(
      '/usr/bin/lockf',
      ['-k', lockPath, process.execPath, entry, udid, '', '--recover'],
      {
        stdio: 'inherit',
      },
    );
  } else {
    recoverSimulator(udid);
  }
}

if (process.argv[1] === entry) await main();
