import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestProject } from 'vitest/node';

const fixtures = path.join(import.meta.dirname, 'fixtures');
const sources = path.resolve(import.meta.dirname, '../../../native/mac-helper/Sources');
const probes = {
  commandReader: [
    path.join(sources, 'CommandReader.swift'),
    path.join(fixtures, 'command-reader/main.swift'),
  ],
  fieldReader: [
    path.join(sources, 'FieldReader.swift'),
    path.join(sources, 'FocusContext.swift'),
    path.join(fixtures, 'field-reader/main.swift'),
  ],
  outputMute: [
    path.join(sources, 'DictationOutputMute.swift'),
    path.join(fixtures, 'dictation-output-mute/main.swift'),
  ],
  archive: [
    path.join(sources, 'PasteboardArchive.swift'),
    path.join(fixtures, 'pasteboard-archive.swift'),
  ],
  chord: [path.join(sources, 'CommandChord.swift'), path.join(fixtures, 'command-chord.swift')],
  clipboard: [path.join(fixtures, 'remote-clipboard-target.swift')],
  click: ['-O', path.join(fixtures, 'click.swift')],
};

declare module 'vitest' {
  interface ProvidedContext {
    hostSwiftProbes: Record<keyof typeof probes, string>;
  }
}

// Build once per isolated run, before shuffled test files acquire focus or touch the clipboard.
// A failed compiler never starts a behavioral test and never reuses another run's output.
export function prepareSwiftProbes(
  project: Pick<TestProject, 'provide'>,
  compile: (args: string[], timeout: number) => void = (args, timeout) =>
    execFileSync('xcrun', args, { timeout }),
  report: (metric: object) => void = (metric) =>
    console.log('[host-vm:swift]', JSON.stringify(metric)),
): () => void {
  const directory = mkdtempSync(path.join(tmpdir(), 'pressay-host-swift-'));
  const cleanup = () => rmSync(directory, { recursive: true, force: true });
  try {
    const executables = {} as Record<keyof typeof probes, string>;
    for (const name of Object.keys(probes) as (keyof typeof probes)[]) {
      const executable = path.join(directory, name);
      const started = performance.now();
      const timeout = name === 'click' ? 120_000 : 60_000;
      let status = 'failed';
      try {
        compile(['swiftc', ...probes[name], '-o', executable], timeout);
        executables[name] = executable;
        status = 'passed';
      } finally {
        report({
          phase: 'compile',
          name,
          status,
          timeout,
          durationMs: Math.round(performance.now() - started),
        });
      }
    }
    project.provide('hostSwiftProbes', executables);
    return cleanup;
  } catch (error) {
    cleanup();
    throw error;
  }
}

export default function setup(project: TestProject): () => void {
  return prepareSwiftProbes(project);
}
