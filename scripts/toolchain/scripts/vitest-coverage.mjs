import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const artifactRoot = new URL('../../../artifacts/coverage/', import.meta.url);

/**
 * Pressay's Vitest coverage is uniform in shape.
 *
 * The include statements must explicitly list the source code to be included; otherwise, V8 only counts the files that are imported by the test.
 * Adding a completely untested file will not reduce the coverage.
 */
export function pressayCoverage(packageName, include, thresholds) {
  return {
    provider: /** @type {'v8'} */ ('v8'),
    clean: true,
    include,
    exclude: ['**/*.d.ts', '**/*.generated.*'],
    // Vitest will clean up reportsDirectory; each configuration loads the exclusive directory to avoid cleaning up reports from other processes.
    reportsDirectory: fileURLToPath(new URL(`${packageName}/${randomUUID()}/`, artifactRoot)),
    reporter: ['text-summary', 'json-summary', 'html'],
    thresholds,
  };
}
