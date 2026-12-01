import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
export const codeRoot = fileURLToPath(new URL('../../', import.meta.url));
export function databaseIdentity(root = codeRoot) {
  const key = createHash('sha256')
    .update(path.join(fs.realpathSync.native(root), 'code'))
    .digest('hex');
  return {
    project: `pressay-${key.slice(0, 12)}`,
    port: 20000 + (parseInt(key.slice(0, 8), 16) % 30000),
    data: path.resolve(root, 'artifacts/postgres'),
  };
}
export function databaseEnvironment(source, root = codeRoot) {
  const identity = databaseIdentity(root);
  const env = {
    ...source,
    COMPOSE_PROJECT_NAME: identity.project,
    PRESSAY_DB_PORT: String(identity.port),
  };
  if (source.DATABASE_URL) {
    const url = new URL(source.DATABASE_URL);
    if (['localhost', '127.0.0.1', '::1'].includes(url.hostname) && url.port === '5437') {
      url.port = String(identity.port);
      env.DATABASE_URL = url.href;
    }
  }
  return env;
}
