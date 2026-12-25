import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Host-only tools run under Linux. Android libraries are still built by the
// Windows NDK. Copy only the inputs of the schema compiler and C++ test.
export function runRimeHost(task, key = null) {
  const node = process.env.DF_PRESSAY_WSL_NODE ?? 'node';
  if (!['schema', 'test'].includes(task) || (task === 'schema' && !/^[a-f0-9]{16}$/u.test(key)))
    throw new Error('Invalid Rime task');
  const distro = process.env.DF_PRESSAY_WSL_DISTRO;
  const script = `set -euo pipefail
src="$PWD"
key=$(printf %s "$src" | sha256sum | cut -c1-24)
root="$HOME/.cache/pressay/rime-host/$key"
mkdir -p "$root"
exec 9>"$root/build.lock"
flock -w 900 9
test "$("$1" -v)" = "$3"
export PATH="$(dirname "$1"):/usr/local/bin:/usr/bin:/bin"
export CMAKE_BUILD_PARALLEL_LEVEL=6
inputs=(apps/mobile/scripts/build-librime.mjs apps/mobile/scripts/build-rime-schema.mjs
apps/mobile/scripts/verification/test-ime.mjs apps/mobile/scripts/rime-wsl.mjs
scripts/development/cache/native-source-cache.mjs
scripts/toolchain/scripts/platform-testing/android-toolchain.mjs
apps/mobile/ime/cpp apps/mobile/ime/lexicon/pinyin-lexicon.txt apps/mobile/ime/schema)
stage=$(mktemp -d "$root/source.XXXXXXXX")
trap 'rm -rf -- "$stage"' EXIT
cp -r --parents -- "\${inputs[@]}" "$stage"
cd "$root"
for name in apps scripts; do
  if test -d "$root/$name"; then mv "$root/$name" "$stage/old-$name"; fi
  mv "$stage/$name" "$root/$name"
done
node apps/mobile/scripts/build-librime.mjs host
if test "$2" = test; then
  node apps/mobile/scripts/verification/test-ime.mjs
else
  node apps/mobile/scripts/build-rime-schema.mjs --copy-to "$src/artifacts/mobile/rime/$4"
fi
`;
  execFileSync(
    'wsl.exe',
    [
      ...(distro ? ['-d', distro] : []),
      '--cd',
      fileURLToPath(new URL('../../../', import.meta.url)),
      '--exec',
      'bash',
      '-c',
      script,
      'pressay-rime',
      node,
      task,
      process.version,
      key ?? 'test',
    ],
    { stdio: 'inherit', windowsHide: true },
  );
}
