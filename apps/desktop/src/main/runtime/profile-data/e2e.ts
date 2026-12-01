import { realpathSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

export const PRESSAY_E2E_USER_DATA_ENV = 'PRESSAY_E2E_USER_DATA_DIR';

export function resolveRuntimeProfileUserData(
  _appDataDirectory: string,
  environment: NodeJS.ProcessEnv,
  temporaryDirectory = tmpdir(),
): string {
  const directory = environment[PRESSAY_E2E_USER_DATA_ENV];
  if (!directory) {
    throw new Error(`E2E Profile 必须显式设置 ${PRESSAY_E2E_USER_DATA_ENV}`);
  }
  if (!path.isAbsolute(directory)) throw new Error('E2E userData 必须是绝对路径');
  let realDirectory: string;
  let realTemporaryDirectory: string;
  try {
    if (!statSync(directory).isDirectory()) throw new Error('不是目录');
    realDirectory = realpathSync(directory);
    realTemporaryDirectory = realpathSync(temporaryDirectory);
  } catch {
    throw new Error('E2E userData 必须指向已存在的临时目录');
  }
  const relative = path.relative(realTemporaryDirectory, realDirectory);
  if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) {
    throw new Error('E2E userData 必须是系统临时目录下的独立子目录');
  }
  return realDirectory;
}
