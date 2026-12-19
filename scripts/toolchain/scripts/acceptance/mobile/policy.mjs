/**
 * The development backend's client version policy, read and written straight in its Postgres
 * container (table `client_version_policies`, see apps/server/src/data-access/
 * client-policy.repository.ts). The server reads the table on every check, so a write takes
 * effect on the client's next policy check. Only for a local development stack.
 */
import { spawnSync } from 'node:child_process';

const VERSION = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/u;
const KIND = /^pressay-[a-z-]+$/u;

/** A policy store over `docker exec <container> psql`. */
export function createPolicy({ container, docker = 'docker' }) {
  const sql = (statement) => {
    const result = spawnSync(
      docker,
      [
        'exec',
        container,
        'sh',
        '-c',
        'psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -At -F "|" -c "$0"',
        statement,
      ],
      { encoding: 'utf8' },
    );
    if (result.status !== 0) {
      throw new Error(`psql in ${container} failed: ${(result.stderr || result.stdout).trim()}`);
    }
    return result.stdout.trim();
  };
  return {
    /** The current lines of the given kinds, keyed by kind. */
    async read(kinds) {
      const lines = {};
      for (const kind of kinds) {
        if (!KIND.test(kind)) throw new Error(`bad client kind ${kind}`);
        const [minimumVersion, recommendedVersion] = sql(
          `select minimum_version, recommended_version from client_version_policies where kind = '${kind}'`,
        ).split('|');
        if (!recommendedVersion) throw new Error(`no policy row for ${kind}`);
        lines[kind] = { minimumVersion, recommendedVersion };
      }
      return lines;
    },
    /** Replaces one kind's line. */
    async write(kind, { minimumVersion, recommendedVersion }) {
      if (!KIND.test(kind)) throw new Error(`bad client kind ${kind}`);
      if (!VERSION.test(minimumVersion) || !VERSION.test(recommendedVersion)) {
        throw new Error('versions must be MAJOR.MINOR.PATCH');
      }
      sql(
        `update client_version_policies set minimum_version = '${minimumVersion}', recommended_version = '${recommendedVersion}' where kind = '${kind}'`,
      );
    },
  };
}
