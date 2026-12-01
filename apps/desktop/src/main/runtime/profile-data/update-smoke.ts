import { realpathSync, statSync } from 'node:fs';
import path from 'node:path';

export const PRESSAY_UPDATE_SMOKE_USER_DATA_ENV = 'PRESSAY_UPDATE_SMOKE_USER_DATA_DIR';

/**
 * Package and upgrade smoke to maintain the production Profile identity and updater, only replacing the data landing point.
 * The path must be the only direct subdirectory under Application Support/Pressay Update Smoke for this round;
 * Runner: Create first, then inject; apply without guessing or creating ownership for testing.
 */
export function resolveRuntimeProfileUserData(
  appDataDirectory: string,
  environment: NodeJS.ProcessEnv,
): string {
  const directory = environment[PRESSAY_UPDATE_SMOKE_USER_DATA_ENV];
  if (!directory) {
    throw new Error(`更新 smoke 必须显式设置 ${PRESSAY_UPDATE_SMOKE_USER_DATA_ENV}`);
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

  const expectedRoot = path.join(realAppData, 'Pressay Update Smoke');
  if (path.dirname(realDirectory) !== expectedRoot) {
    throw new Error(`更新 smoke userData 必须是 ${expectedRoot} 下的直接子目录`);
  }
  return realDirectory;
}
