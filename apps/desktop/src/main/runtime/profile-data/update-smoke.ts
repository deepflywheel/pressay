import { readFileSync, realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export const PRESSAY_UPDATE_SMOKE_USER_DATA_ENV = 'PRESSAY_UPDATE_SMOKE_USER_DATA_DIR';
export const PRESSAY_UPDATE_SMOKE_ROOT_NAME = 'Pressay Update Smoke';

/**
 * Squirrel/ShipIt relaunches the updated bundle through LaunchServices from a launchd-spawned
 * helper, so the relaunched process never inherits the runner's environment. The runner therefore
 * also writes a relaunch binding next to the run directory, keyed by the installed bundle name.
 */
export function updateSmokeRelaunchBindingName(bundlePath: string): string {
  return `${path.basename(bundlePath)}.relaunch.json`;
}

/** `<bundle>.app/Contents/MacOS/<executable>` → `<bundle>.app`. */
function bundleOf(executablePath: string): string {
  return path.resolve(executablePath, '..', '..', '..');
}

function relaunchBoundDirectory(appDataDirectory: string, executablePath: string): string | null {
  const bundle = bundleOf(executablePath);
  const binding = path.join(
    appDataDirectory,
    PRESSAY_UPDATE_SMOKE_ROOT_NAME,
    updateSmokeRelaunchBindingName(bundle),
  );
  let parsed: unknown;
  try {
    parsed = JSON.parse(readFileSync(binding, 'utf8'));
  } catch {
    return null;
  }
  const record = parsed as { bundle?: unknown; userDataDirectory?: unknown } | null;
  if (record?.bundle !== bundle || typeof record.userDataDirectory !== 'string') {
    throw new Error(`更新 smoke 重启绑定与当前安装位置不符：${binding}`);
  }
  return record.userDataDirectory;
}

/**
 * Package and upgrade smoke to maintain the production Profile identity and updater, only replacing the data landing point.
 * The path must be the only direct subdirectory under Application Support/Pressay Update Smoke for this round;
 * Runner: Create first, then inject; apply without guessing or creating ownership for testing.
 * The environment variable wins; the relaunch binding written by the runner covers the ShipIt relaunch.
 */
export function resolveRuntimeProfileUserData(
  appDataDirectory: string,
  environment: NodeJS.ProcessEnv,
  executablePath: string = process.execPath,
): string {
  const directory =
    environment[PRESSAY_UPDATE_SMOKE_USER_DATA_ENV] ??
    relaunchBoundDirectory(appDataDirectory, executablePath);
  if (!directory) {
    throw new Error(
      `更新 smoke 必须显式设置 ${PRESSAY_UPDATE_SMOKE_USER_DATA_ENV} 或由 runner 写入重启绑定`,
    );
  }
  if (!path.isAbsolute(directory)) throw new Error('更新 smoke userData 必须是绝对路径');

  let realAppData: string;
  let realDirectory: string;
  try {
    realAppData = realpathSync(appDataDirectory);
    if (!statSync(directory).isDirectory()) throw new Error('不是目录');
    realDirectory = realpathSync(directory);
  } catch {
    throw new Error('更新 smoke userData 必须指向已存在的本轮目录');
  }

  const expectedRoot = path.join(realAppData, PRESSAY_UPDATE_SMOKE_ROOT_NAME);
  if (path.dirname(realDirectory) !== expectedRoot) {
    throw new Error(`更新 smoke userData 必须是 ${expectedRoot} 下的直接子目录`);
  }
  return realDirectory;
}
