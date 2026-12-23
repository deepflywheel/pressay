import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import lockfile from 'proper-lockfile';
import { parse } from 'yaml';
import { electronToolCaches } from '../../development/cache/electron-cache.mjs';

const root = path.resolve(import.meta.dirname, '../../..');
const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const cache = () => electronToolCaches().electron_config_cache;

export function lockedElectron(workspace = root) {
  const desktop = createRequire(path.join(workspace, 'apps/desktop/package.json'));
  const manifest = desktop.resolve('electron/package.json');
  const directory = path.dirname(manifest);
  const { version } = readJson(manifest);
  const lock = parse(fs.readFileSync(path.join(workspace, 'pnpm-lock.yaml'), 'utf8'));
  const locked = lock.importers['apps/desktop'].devDependencies.electron.version.split('(')[0];
  if (!/^\d+\.\d+\.\d+$/u.test(version) || version !== locked)
    throw new Error('Electron 安装版本与锁文件不一致');
  const filename = `electron-v${version}-darwin-arm64.zip`;
  const checksum = readJson(path.join(directory, 'checksums.json'))[filename];
  if (!/^[a-f0-9]{64}$/u.test(checksum)) throw new Error('缺少锁定包内的 Electron 校验和');
  return { manifest, directory, version, filename, checksum };
}

const transportErrors = new Set([
  'ECONNRESET',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EPIPE',
  'ERR_HTTP2_STREAM_ERROR',
  'UND_ERR_SOCKET',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
]);

async function fetchArchive(url, destination, request, wait) {
  for (let attempt = 1; ; attempt++) {
    try {
      const response = await request(url, { signal: AbortSignal.timeout(300_000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw Object.assign(new Error(`Electron 下载 HTTP ${response.status}`), {
          status: response.status,
          retryAfter: response.headers.get('retry-after'),
        });
      }
      if (!response.body) throw new Error('Electron 下载返回空响应');
      await pipeline(response.body, fs.createWriteStream(destination));
      return;
    } catch (error) {
      const code = error.cause?.code ?? error.code;
      const temporary =
        transportErrors.has(code) ||
        error.name === 'TimeoutError' ||
        (error instanceof TypeError && error.message === 'terminated') ||
        [408, 429, 500, 502, 503, 504].includes(error.status);
      const retryAfter =
        Number(error.retryAfter) * 1000 || Date.parse(error.retryAfter) - Date.now() || 0;
      if (!temporary || attempt === 3 || retryAfter > 60_000) throw error;
      const delay = Math.max(
        retryAfter,
        1000 * 2 ** (attempt - 1) + Math.floor(Math.random() * 500),
      );
      console.error(
        `[df-macos-e2e] Electron 下载暂时失败 reason=${error.status ?? code ?? error.message} attempt=${attempt} retry_ms=${delay}`,
      );
      await wait(delay);
    }
  }
}

// Use the same native cache key and checksum validation as the pinned Electron
// installer. Only the host downloader is allowed to make a network request.
export async function cacheArchive(
  { manifest, filename, version, checksum },
  { cacheRoot = cache(), source, request = fetch, wait = sleep } = {},
) {
  const { downloadArtifact } = await import(
    pathToFileURL(createRequire(manifest).resolve('@electron/get'))
  );
  const url = `https://github.com/electron/electron/releases/download/v${version}/${filename}`;
  fs.mkdirSync(cacheRoot, { recursive: true });
  const release = await lockfile.lock(path.join(cacheRoot, filename), {
    realpath: false,
    stale: 90_000,
    retries: { retries: 500, minTimeout: 100, maxTimeout: 2000, factor: 1.5 },
  });
  let origin = 'hit';
  try {
    const archive = await downloadArtifact({
      artifactName: 'electron',
      arch: 'arm64',
      platform: 'darwin',
      version,
      cacheRoot,
      tempDirectory: cacheRoot,
      checksums: { [filename]: checksum },
      mirrorOptions: { resolveAssetURL: async () => url },
      downloader: {
        async download(remote, destination) {
          if (source) {
            origin = 'import';
            await fs.promises.copyFile(source, destination);
          } else {
            origin = 'download';
            await fetchArchive(remote, destination, request, wait);
          }
        },
      },
    });
    if (path.basename(archive) !== filename) throw new Error('Electron 缓存版本不一致');
    console.error(
      `[df-macos-e2e] Electron ${filename} cache=${origin} bytes=${fs.statSync(archive).size} sha256=${checksum}`,
    );
    return archive;
  } finally {
    await release();
  }
}

export async function installArchive(spec, source, cacheRoot = cache()) {
  const hash = createHash('sha256');
  await pipeline(fs.createReadStream(source), hash);
  if (hash.digest('hex') !== spec.checksum) throw new Error('传入的 Electron 归档校验失败');
  await cacheArchive(spec, { cacheRoot, source });
  // Run the package's install-electron entry without network permission. It
  // must only read the verified local ZIP, even if the cache disappears.
  execFileSync(
    process.execPath,
    [
      '--permission',
      '--allow-fs-read=*',
      '--allow-fs-write=*',
      '--allow-addons',
      path.join(spec.directory, 'install.js'),
      '--no',
    ],
    {
      env: {
        HOME: process.env.HOME,
        PATH: process.env.PATH,
        TMPDIR: process.env.TMPDIR,
        electron_config_cache: cacheRoot,
      },
      stdio: 'inherit',
    },
  );
}

const executable = 'Electron.app/Contents/MacOS/Electron';

function binaryEvidence(spec, bytes) {
  // The darwin-arm64 release contains a thin little-endian 64-bit Mach-O.
  if (
    bytes.length < 32 ||
    bytes.readUInt32LE(0) !== 0xfeedfacf ||
    bytes.readUInt32LE(4) !== 0x0100000c
  )
    throw new Error('Electron 可执行文件不是 arm64 Mach-O');
  return [spec.version, spec.checksum, createHash('sha256').update(bytes).digest('hex')].join(':');
}

// Importing the Electron entry point can fetch a missing binary. Proof reads
// only the pinned package and the expected files within its own installation.
export function installedEvidence(spec) {
  const { directory, version } = spec;
  const dist = path.join(directory, 'dist');
  const file = path.join(dist, executable);
  if (
    fs.readFileSync(path.join(directory, 'path.txt'), 'utf8') !== executable ||
    fs.readFileSync(path.join(dist, 'version'), 'utf8').replace(/^v/u, '') !== version ||
    fs.realpathSync(file) !== file ||
    !fs.statSync(file).isFile()
  )
    throw new Error('Electron 安装路径或版本不一致');
  fs.accessSync(file, fs.constants.X_OK);
  return binaryEvidence(spec, fs.readFileSync(file));
}

if (import.meta.main) {
  const spec = lockedElectron();
  const [action, source] = process.argv.slice(2);
  if (action === 'prepare') {
    const archive = await cacheArchive(spec);
    const bytes = execFileSync('/usr/bin/unzip', ['-p', archive, executable], {
      maxBuffer: 16 * 1024 * 1024,
    });
    console.log(binaryEvidence(spec, bytes));
    console.log(archive);
  } else if (action === 'verify') console.log(installedEvidence(spec));
  else if (action === 'install' && source) await installArchive(spec, source);
  else throw new Error('用法：electron-seed prepare | install <ZIP> | verify');
}
