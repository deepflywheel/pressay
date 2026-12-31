import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { createCluster } from './embedded-postgres.js';

declare module 'vitest' {
  interface ProvidedContext {
    pressayBlankCluster: string | undefined;
  }
}

export default async function setup(project: TestProject) {
  const directory = mkdtempSync(join(tmpdir(), 'pressay-empty-pg-'));
  const cleanup = () => rmSync(directory, { recursive: true, force: true });
  try {
    await createCluster(directory, 5432).initialise();
    project.provide('pressayBlankCluster', directory);
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}
