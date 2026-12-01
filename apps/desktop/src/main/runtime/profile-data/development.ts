import { mkdirSync } from 'node:fs';
import path from 'node:path';

export function resolveRuntimeProfileUserData(
  appDataDirectory: string,
  _environment: NodeJS.ProcessEnv,
): string {
  const directory = path.join(appDataDirectory, 'Pressay Dev');
  mkdirSync(directory, { recursive: true });
  return directory;
}
