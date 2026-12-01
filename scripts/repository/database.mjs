import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { databaseIdentity, databaseEnvironment } from '../development/development-database.mjs';
import { buildComposeActionArgs, run } from '../../scripts/toolchain/scripts/dev-postgres-core.mjs';
export function assertOwnedDatabase(containers, identity) {
  for (const container of containers) {
    if (
      (container.Name === '/pressay-postgres' ||
        container.Config?.Labels?.['com.docker.compose.project'] === identity.project) &&
      !(container.Mounts ?? []).some(
        (mount) => mount.Type === 'bind' && path.resolve(mount.Source) === identity.data,
      )
    ) {
      throw new Error(
        '发现旧外部 PostgreSQL 数据卷或归属不符的容器；请先备份并迁移到产品 artifacts/postgres，再显式移除旧容器。',
      );
    }
  }
}
export default () => ({
  run(action, source, databaseConfig) {
    const { productRoot } = databaseConfig;
    const identity = databaseIdentity(productRoot);
    const ids = spawnSync('docker', ['ps', '-aq', '--filter', 'name=pressay'], {
      encoding: 'utf8',
    });
    if (ids.error || ids.status !== 0) throw new Error('无法检查 PostgreSQL 容器归属');
    if (ids.stdout.trim()) {
      const inspected = spawnSync('docker', ['inspect', ...ids.stdout.trim().split(/\s+/u)], {
        encoding: 'utf8',
      });
      if (inspected.status !== 0) throw new Error('无法检查 PostgreSQL 数据卷归属');
      assertOwnedDatabase(JSON.parse(inspected.stdout), identity);
    }
    const config = { ...databaseConfig, composeProject: identity.project };
    const env = databaseEnvironment(source, productRoot);
    run('docker', buildComposeActionArgs(config, action), { cwd: productRoot, env });
    if (action === 'reset') {
      fs.rmSync(identity.data, { recursive: true, force: true });
      run('docker', buildComposeActionArgs(config, 'start'), { cwd: productRoot, env });
    }
  },
});
