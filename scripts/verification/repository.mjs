import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '../..');
const execute = (file, args) =>
  execFileSync(file, args, { cwd: root, stdio: 'inherit', windowsHide: true });
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
if (process.platform !== 'win32' || !process.env.DF_PRESSAY_WSL_NODE) {
  execute(process.execPath, ['--test', 'tests/repository/*.test.mjs']);
} else {
  // The suite exercises Unix file modes, symbolic links and rsync. Run it
  // in full on a Linux filesystem, plus the real native Windows drivers.
  const clean = () => {
    if (git('status', '--porcelain'))
      throw new Error('WSL repository tests require a clean checkout');
    return git('rev-parse', 'HEAD');
  };
  const head = clean();
  const base = path.join(root, 'artifacts/commands/verify');
  mkdirSync(base, { recursive: true });
  const dir = mkdtempSync(path.join(base, 'wsl-repository-'));
  try {
    execute('git', ['bundle', 'create', path.join(dir, 'source.bundle'), 'HEAD']);
    const script = `set -euo pipefail
export PATH="$(dirname "$1"):$2:/usr/local/bin:/usr/bin:/bin"
test "$(node -v)" = "$3"
mkdir -p "$HOME/.cache/pressay"
work=$(mktemp -d "$HOME/.cache/pressay/repository.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
git clone --quiet "$PWD/source.bundle" "$work/repo"
cd "$work/repo"
test "$(git rev-parse HEAD)" = "$4"
test -z "$(git status --porcelain)"
pnpm --filter . --filter @pressay/desktop... install --frozen-lockfile --ignore-scripts
node --test tests/repository/*.test.mjs
test -z "$(git status --porcelain)"
`;
    const distro = process.env.DF_PRESSAY_WSL_DISTRO;
    execute('wsl.exe', [
      ...(distro ? ['-d', distro] : []),
      '--cd',
      dir,
      '--exec',
      'bash',
      '-c',
      script,
      'pressay-tests',
      process.env.DF_PRESSAY_WSL_NODE,
      process.env.DF_PRESSAY_WSL_PNPM_BIN ?? '/usr/local/bin',
      process.version,
      head,
    ]);
    execute(process.execPath, [
      '--test',
      'tests/repository/toolchain-agent-delivery-resource-locks.test.mjs',
      'tests/repository/toolchain-windows-host-drivers.test.mjs',
      'tests/repository/toolchain-platform-testing-android-toolchain.test.mjs',
      'tests/repository/native-source-cache.test.mjs',
    ]);
    if (clean() !== head) throw new Error('Repository changed while running WSL checks');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
