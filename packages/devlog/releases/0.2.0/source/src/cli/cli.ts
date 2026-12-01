#!/usr/bin/env node
import { hideBin } from 'yargs/helpers';
import yargs from 'yargs/yargs';
import {
  formatDevlogReadDiagnostics,
  hasReadErrors,
  readDevlogDataset,
  type DevlogReadResult,
} from './io.js';
import {
  buildTraceReport,
  formatTraceReport,
  formatTraceTimeline,
} from './report.js';
import { loadDevlogReporter } from './reporter.js';

const DEVLOG_COMMANDS = new Set(['trace', 'entity', 'report', 'validate']);

type CommonArgs = {
  dir?: string;
  reporter?: string;
  strict?: boolean;
};

export async function runDevlogCli(args: string[]): Promise<void> {
  await yargs(normalizeCliArgs(args))
    .scriptName('deepflywheel-devlog')
    .command(
      'trace',
      'show an exact trace timeline',
      (command: any) =>
        addCommonOptions(command).option('trace', {
          type: 'string',
          demandOption: true,
          describe: 'trace id',
        }),
      async (argv: CommonArgs & { trace: string }) => {
        const result = await readForQuery(argv, (record) =>
          record.trace_id === argv.trace
        );
        process.stdout.write(`${formatTraceTimeline(result.entries)}\n`);
        writeDiagnostics(result);
      }
    )
    .command(
      'entity',
      'show a report for a specific entity',
      (command: any) =>
        addCommonOptions(command)
          .option('type', {
            type: 'string',
            demandOption: true,
            describe: 'entity type',
          })
          .option('id', {
            type: 'string',
            demandOption: true,
            describe: 'entity id',
          }),
      async (argv: CommonArgs & { type: string; id: string }) => {
        const result = await readForQuery(
          argv,
          (record) =>
            record['entity.type'] === argv.type &&
            record['entity.id'] === argv.id
        );
        await writeReport(result, argv.reporter);
      }
    )
    .command(
      'report',
      'show an aggregated trace report',
      (command: any) =>
        addCommonOptions(command).option('trace', {
          type: 'string',
          demandOption: true,
          describe: 'trace id',
        }),
      async (argv: CommonArgs & { trace: string }) => {
        const result = await readForQuery(argv, (record) =>
          record.trace_id === argv.trace
        );
        await writeReport(result, argv.reporter);
      }
    )
    .command(
      'validate',
      'strictly validate all devlog records',
      (command: any) =>
        command.option('dir', {
          type: 'string',
          describe: 'dev log directory',
        }),
      async (argv: { dir?: string }) => {
        const result = await readDevlogDataset({
          ...(argv.dir ? { dir: argv.dir } : {}),
        });
        process.stdout.write(
          `${formatDevlogReadDiagnostics(result.diagnostics)}\n`
        );
        if (hasReadErrors(result.diagnostics)) process.exitCode = 1;
      }
    )
    .demandCommand(1)
    .strict()
    .parseAsync();
}

function addCommonOptions(command: any): any {
  return command
    .option('dir', {
      type: 'string',
      describe: 'dev log directory',
    })
    .option('reporter', {
      type: 'string',
      describe: 'product-owned reporter module path',
    })
    .option('strict', {
      type: 'boolean',
      default: false,
      describe: 'fail when input contains invalid or unsupported records',
    });
}

async function readForQuery(
  argv: CommonArgs,
  predicate: NonNullable<
    NonNullable<Parameters<typeof readDevlogDataset>[0]>['predicate']
  >
): Promise<DevlogReadResult> {
  return readDevlogDataset({
    ...(argv.dir ? { dir: argv.dir } : {}),
    predicate,
    ...(argv.strict !== undefined ? { strict: argv.strict } : {}),
  });
}

async function writeReport(
  result: DevlogReadResult,
  reporterPath: string | undefined
): Promise<void> {
  const reporter = await loadDevlogReporter(reporterPath);
  const sections = reporter ? await reporter(result.entries) : [];
  process.stdout.write(
    `${formatTraceReport(buildTraceReport(result.entries), sections)}\n`
  );
  writeDiagnostics(result);
}

function writeDiagnostics(result: DevlogReadResult): void {
  if (!hasReadErrors(result.diagnostics)) return;
  process.stderr.write(
    `devlog input warning: ${formatDevlogReadDiagnostics(result.diagnostics)}\n`
  );
}

function normalizeCliArgs(args: string[]): string[] {
  const normalized = args[0] === '--' ? args.slice(1) : args;
  if (
    normalized.length >= 2 &&
    DEVLOG_COMMANDS.has(normalized[0] ?? '') &&
    normalized[1] === '--'
  ) {
    return [normalized[0] as string, ...normalized.slice(2)];
  }
  return normalized;
}

void runDevlogCli(hideBin(process.argv)).catch((error) => {
  const message =
    error instanceof Error ? (error.stack ?? error.message) : String(error);
  process.stderr.write(`${message}\n`);
  process.exitCode = 1;
});
