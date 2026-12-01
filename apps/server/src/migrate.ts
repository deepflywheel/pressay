import { closeDatabase } from './platform/db/database.js';
import { parseMigrateMode, runMigrate } from './platform/db/migrate-command.js';
import { flushServerDevlog, logServerEvent } from './platform/logger.js';

/** Independent migration entry point; see platform/db/migrate-command.ts for semantics. Usage: `pnpm run migrate [apply|status]`. */
async function main(): Promise<void> {
  let exitCode = 0;
  try {
    const result = await runMigrate(parseMigrateMode(process.argv.slice(2)));
    logServerEvent('info', {
      eventName: 'database.migrate.finished',
      attrs: { mode: result.mode, migration_count: result.migrations.length },
    });
    process.stdout.write(`${JSON.stringify(result)}\n`);
  } catch (error) {
    exitCode = 1;
    logServerEvent('error', { eventName: 'database.migrate.failed', error });
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
  } finally {
    await closeDatabase().catch(() => undefined);
    await flushServerDevlog().catch(() => undefined);
  }
  process.exit(exitCode);
}

void main();
