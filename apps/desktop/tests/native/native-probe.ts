import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../', import.meta.url));
const dotnet = process.env['DOTNET_EXE'] || 'dotnet';

// DOTNET_EXE also runs the portable Windows policy probes on a Mac.
export const nativePlatforms = ['darwin', 'win32'] as const;
export const canRun = (platform: (typeof nativePlatforms)[number]): boolean =>
  platform === process.platform || (platform === 'win32' && !!process.env['DOTNET_EXE']);

export function withProbe<T>(
  platform: 'darwin' | 'win32',
  source: { swift: string[]; fixture: string; project: string },
  body: (run: (args: string[], input?: string) => string) => T,
): T {
  const dir = mkdtempSync(path.join(tmpdir(), 'pressay-probe-'));
  try {
    const options = { cwd: root, encoding: 'utf8' as const, timeout: 20000 };
    if (platform === 'darwin') {
      const binary = path.join(dir, 'probe');
      execFileSync(
        'swiftc',
        [
          ...source.swift.map((name) => 'native/mac-helper/Sources/' + name + '.swift'),
          source.fixture,
          '-o',
          binary,
        ],
        options,
      );
      return body((args, input) => execFileSync(binary, args, { ...options, input }));
    }
    const name = path.basename(source.project, '.csproj');
    execFileSync(dotnet, ['build', source.project, '--artifacts-path', dir], options);
    const dll = path.join(dir, 'bin', name, 'debug', name + '.dll');
    return body((args, input) => execFileSync(dotnet, [dll, ...args], { ...options, input }));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
