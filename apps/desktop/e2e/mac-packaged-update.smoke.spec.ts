import { DatabaseSync } from 'node:sqlite';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  createReadStream,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { createServer, type Server } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

import { chromium, expect, test, type Browser, type Page } from '@playwright/test';

interface SmokeManifest {
  readonly schemaVersion: number;
  readonly sourceInputSha256: string;
  readonly signingIdentity: string;
  readonly feedUrl: string;
  readonly artifacts: readonly {
    readonly lane: 'old' | 'new';
    readonly version: string;
    readonly zip: ArtifactProof;
    readonly metadata: ArtifactProof;
    readonly dmg?: ArtifactProof;
  }[];
}

interface ArtifactProof {
  readonly path: string;
  readonly sha256: string;
  readonly bytes: number;
}

test('当前源码的 Developer ID 签名旧版经 Squirrel/ShipIt 升级并由新版重开', async () => {
  test.setTimeout(300_000);
  const sourceRoot = process.env['PRESSAY_UPDATE_SMOKE_ROOT'];
  if (!sourceRoot) throw new Error('必须由专用打包态门禁传入 PRESSAY_UPDATE_SMOKE_ROOT');
  const production = process.env['PRESSAY_UPDATE_TARGET'] === 'production';
  const profile = path.join(homedir(), 'Library/Application Support/Pressay');
  if (production && lstatSync(profile, { throwIfNoEntry: false })) {
    throw new Error('正式 ZIP 必须在没有现有 Pressay 数据的全新客机中启动');
  }
  const manifest = JSON.parse(
    readFileSync(path.join(sourceRoot, 'build-manifest.json'), 'utf8'),
  ) as SmokeManifest;
  if (
    manifest.schemaVersion !== 2 ||
    !/^[a-f0-9]{64}$/u.test(manifest.sourceInputSha256) ||
    !process.env.DF_PRESSAY_MAC_SIGNING_IDENTITY ||
    manifest.signingIdentity !== process.env.DF_PRESSAY_MAC_SIGNING_IDENTITY ||
    manifest.feedUrl !== 'http://127.0.0.1:48219'
  ) {
    throw new Error('升级 smoke 来源清单无效');
  }
  const oldArtifact = manifest.artifacts.find((artifact) => artifact.lane === 'old');
  const newArtifact = manifest.artifacts.find((artifact) => artifact.lane === 'new');
  if (!oldArtifact || !newArtifact) throw new Error('升级 smoke 缺少 old/new 产物');
  if (!oldArtifact.dmg || newArtifact.dmg) {
    throw new Error('升级 smoke 必须只由 old lane 提供首次安装 DMG');
  }
  if (oldArtifact.version === newArtifact.version) throw new Error('升级 smoke 版本没有前进');

  const temporary = mkdtempSync(path.join(tmpdir(), 'pressay-packaged-update-'));
  const mountedRoot = path.join(temporary, 'mounted');
  const bundle = path.join('/Applications', `Pressay Update Smoke ${String(process.pid)}.app`);
  const executable = path.join(bundle, 'Contents/MacOS/Pressay');
  const updateSmokeUserDataRoot = path.join(
    homedir(),
    'Library/Application Support/Pressay Update Smoke',
  );
  const oldZip = path.join(sourceRoot, oldArtifact.zip.path);
  const oldDmg = path.join(sourceRoot, oldArtifact.dmg.path);
  const newZip = path.join(sourceRoot, newArtifact.zip.path);
  const newMetadata = path.join(sourceRoot, newArtifact.metadata.path);
  const newFeed = path.join(sourceRoot, 'new');
  let server: Server | undefined;
  let browser: Browser | undefined;
  let application: ChildProcess | undefined;
  let installedByTest = false;
  let updateSmokeUserData = '';
  let relaunchBinding = '';
  let dmgAttached = false;

  try {
    assertArtifact(oldZip, oldArtifact.zip);
    assertArtifact(oldDmg, oldArtifact.dmg);
    assertArtifact(newZip, newArtifact.zip);
    assertArtifact(newMetadata, newArtifact.metadata);
    if (existsSync(bundle)) throw new Error(`升级 smoke 安装目标已存在：${bundle}`);
    mkdirSync(updateSmokeUserDataRoot, { recursive: true });
    updateSmokeUserData = mkdtempSync(path.join(updateSmokeUserDataRoot, 'run-'));
    // ShipIt relaunches the updated bundle through LaunchServices, which drops this runner's
    // environment; the binding lets the relaunched app find this round's data directory.
    relaunchBinding = path.join(updateSmokeUserDataRoot, `${path.basename(bundle)}.relaunch.json`);
    writeFileSync(
      relaunchBinding,
      JSON.stringify({ bundle, userDataDirectory: updateSmokeUserData }),
      { mode: 0o600 },
    );
    const userId = 'f6f26c55-58eb-499b-afe8-ebc8a9eb302a';
    const credentials = JSON.stringify({
      userId,
      session: { accessToken: 'smoke-session-'.repeat(4), expiresAt: '2099-01-01T00:00:00.000Z' },
    });
    const history =
      JSON.stringify({
        id: 'smoke-history',
        status: 'inserted',
        text: '验收历史',
        appName: null,
        detectedLanguage: 'zh',
        durationMs: 1000,
        wordCount: 4,
        createdAt: new Date().toISOString(),
      }) + '\n';
    const accountDirectory = path.join(updateSmokeUserData, 'accounts', userId);
    mkdirSync(accountDirectory, { recursive: true });
    const historyPath = path.join(accountDirectory, 'history.jsonl');
    const credentialsPath = path.join(updateSmokeUserData, 'auth.json');
    writeFileSync(credentialsPath, credentials, { mode: 0o600 });
    writeFileSync(historyPath, history, { mode: 0o600 });
    mkdirSync(mountedRoot);
    execFileSync(
      'hdiutil',
      ['attach', '-nobrowse', '-readonly', '-mountpoint', mountedRoot, oldDmg],
      { stdio: 'inherit' },
    );
    dmgAttached = true;
    const mountedBundle = path.join(mountedRoot, 'Pressay.app');
    const applicationsLink = path.join(mountedRoot, 'Applications');
    if (!existsSync(mountedBundle)) throw new Error('首次安装 DMG 缺少 Pressay.app');
    if (
      !lstatSync(applicationsLink).isSymbolicLink() ||
      readlinkSync(applicationsLink) !== '/Applications'
    ) {
      throw new Error('首次安装 DMG 缺少指向 /Applications 的标准入口');
    }
    assertBundle(mountedBundle, oldArtifact.version);
    execFileSync('ditto', [mountedBundle, bundle]);
    installedByTest = true;
    execFileSync('hdiutil', ['detach', mountedRoot], { stdio: 'inherit' });
    dmgAttached = false;
    assertBundle(bundle, oldArtifact.version);

    const requested = new Set<string>();
    server = createUpdateFeedServer(newFeed, requested, newArtifact.version);
    await listen(server, 48_219);

    const debugPort = await availablePort();
    application = spawn(
      executable,
      [
        '--no-sandbox',
        '--disable-gpu',
        `--remote-debugging-port=${debugPort}`,
        '--remote-allow-origins=*',
      ],
      {
        env: {
          ...process.env,
          PRESSAY_UPDATE_SMOKE_USER_DATA_DIR: updateSmokeUserData,
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      },
    );
    const launchLog = captureProcessOutput(application);
    browser = await connectToPackagedApp(application, debugPort, launchLog);
    const page = await firstUpdateDialogPage(browser, application, launchLog);
    const oldPid = application.pid;
    if (!oldPid) throw new Error('旧版打包应用没有进程 PID');
    const initial = await page.evaluate(() => window.pressay.updates.get());
    expect(initial.currentVersion).toBe(oldArtifact.version);
    const closed = waitForProcessExit(application);
    await page.evaluate(() => window.pressay.updates.setDialogOpen(true));
    await Promise.race([
      closed,
      new Promise((_, reject) =>
        setTimeout(() => reject(new Error('旧版未自动重启安装')), 120_000),
      ),
    ]);
    expect(requested.has('/api/client-policy')).toBe(true);
    expect(requested.has(`/${path.basename(newArtifact.metadata.path)}`)).toBe(true);
    expect(requested.has(`/${path.basename(newArtifact.zip.path)}`)).toBe(true);
    application = undefined;
    await browser.close().catch(() => undefined);
    browser = undefined;

    await expect.poll(() => bundleVersion(bundle), { timeout: 90_000 }).toBe(newArtifact.version);
    await expect
      .poll(() => runningBundlePids(executable).some((pid) => pid !== oldPid), { timeout: 60_000 })
      .toBe(true);
    if (production) {
      // The unmodified production ZIP uses its own profile and never calls the loopback feed.
      // Require a renderer parented by the relaunched executable in this disposable guest.
      await expect
        .poll(
          () => {
            if (!existsSync(profile)) return false;
            const pids = runningBundlePids(executable).filter((pid) => pid !== oldPid);
            return execFileSync('ps', ['-axo', 'ppid=,command='], { encoding: 'utf8' })
              .split('\n')
              .some((line) => {
                const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
                return (
                  match &&
                  pids.includes(Number(match[1])) &&
                  match[2]?.startsWith(bundle + '/') &&
                  match[2].includes('--type=renderer')
                );
              });
          },
          { timeout: 60_000 },
        )
        .toBe(true);
    } else {
      await expect
        .poll(() => requested.has(`pressay-macos/${newArtifact.version}`), { timeout: 60_000 })
        .toBe(true);
    }
    assertBundle(bundle, newArtifact.version);
    expect(readFileSync(credentialsPath, 'utf8')).toBe(credentials);
    await expect
      .poll(() => {
        const file = path.join(accountDirectory, 'account.sqlite');
        if (!existsSync(file)) return null;
        const db = new DatabaseSync(file, { readOnly: true });
        try {
          return db.prepare('SELECT text FROM history WHERE id=?').get('smoke-history')?.text;
        } finally {
          db.close();
        }
      })
      .toBe('验收历史');
  } finally {
    if (application?.pid && application.exitCode === null && application.signalCode === null) {
      try {
        process.kill(application.pid, 'SIGKILL');
      } catch {
        // Process already ended.
      }
    }
    await browser?.close().catch(() => undefined);
    for (const pid of runningBundlePids(executable)) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch {
        // Process already ended.
      }
    }
    if (server) await closeServer(server);
    if (dmgAttached) {
      try {
        execFileSync('hdiutil', ['detach', mountedRoot, '-force'], { stdio: 'inherit' });
      } catch {
        // The mount may already have disappeared after a preceding failure.
      }
    }
    if (installedByTest) rmSync(bundle, { recursive: true, force: true });
    if (relaunchBinding) rmSync(relaunchBinding, { force: true });
    if (updateSmokeUserData) rmSync(updateSmokeUserData, { recursive: true, force: true });
    try {
      rmdirSync(updateSmokeUserDataRoot);
    } catch {
      // The common parent directory will be retained during the current round of concurrency; no ownership of others will be cleared this round.
    }
    rmSync(temporary, { recursive: true, force: true });
  }
});

function createUpdateFeedServer(
  root: string,
  requested: Set<string>,
  recommendedVersion: string,
): Server {
  return createServer((request, response) => {
    try {
      const requestPath = decodeURIComponent(
        new URL(request.url ?? '/', 'http://127.0.0.1').pathname,
      );
      requested.add(requestPath);
      if (requestPath === '/api/client-policy') {
        const identity = request.headers['x-df-client'];
        if (typeof identity !== 'string' || !identity.startsWith('pressay-macos/')) {
          response.writeHead(400).end();
          return;
        }
        requested.add(identity);
        response.writeHead(200, { 'Content-Type': 'application/json' }).end(
          JSON.stringify({
            status: identity.endsWith('/' + recommendedVersion) ? 'supported' : 'deprecated',
            minimumVersion: '0.0.0',
            recommendedVersion,
            downloadUrl: 'https://pressay.ai/en/download/',
          }),
        );
        return;
      }
      const name = path.basename(requestPath);
      if (!name || name !== requestPath.slice(1)) {
        response.writeHead(404).end();
        return;
      }
      const target = path.join(root, name);
      if (!existsSync(target) || !statSync(target).isFile()) {
        response.writeHead(404).end();
        return;
      }
      const size = statSync(target).size;
      const range = /^bytes=(\d+)-(\d*)$/u.exec(request.headers.range ?? '');
      if (range) {
        const start = Number(range[1]);
        const end = range[2] ? Number(range[2]) : size - 1;
        response.writeHead(206, {
          'accept-ranges': 'bytes',
          'content-length': end - start + 1,
          'content-range': `bytes ${start}-${end}/${size}`,
          'content-type': contentType(target),
        });
        if (request.method === 'HEAD') response.end();
        else createReadStream(target, { start, end }).pipe(response);
        return;
      }
      response.writeHead(200, {
        'accept-ranges': 'bytes',
        'content-length': size,
        'content-type': contentType(target),
      });
      if (request.method === 'HEAD') response.end();
      else createReadStream(target).pipe(response);
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  });
}

function contentType(file: string): string {
  return file.endsWith('.yml') ? 'text/yaml; charset=utf-8' : 'application/octet-stream';
}

async function firstUpdateDialogPage(
  browser: Browser,
  application: ChildProcess,
  launchLog: () => string,
): Promise<Page> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    const page = browser
      .contexts()
      .flatMap((context) => context.pages())
      // Floating windows can read the version but cannot open the update dialog.
      .find(
        (candidate) =>
          !candidate.isClosed() &&
          /\/(?:hub|login|onboarding)\.html$/u.test(new URL(candidate.url()).pathname),
      );
    if (page) {
      await page.waitForLoadState('domcontentloaded');
      return page;
    }
    if (application.exitCode !== null || application.signalCode !== null) {
      throw new Error(
        `打包版在创建窗口前退出：exit=${String(application.exitCode)} ` +
          `signal=${String(application.signalCode)}\n${launchLog()}`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`打包版没有创建可打开更新弹窗的窗口\n${launchLog()}`);
}

async function connectToPackagedApp(
  application: ChildProcess,
  port: number,
  launchLog: () => string,
): Promise<Browser> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    if (application.exitCode !== null || application.signalCode !== null) {
      throw new Error(
        `旧版打包应用在 CDP 就绪前退出：exit=${String(application.exitCode)} ` +
          `signal=${String(application.signalCode)}\n${launchLog()}`,
      );
    }
    try {
      return await chromium.connectOverCDP(`http://127.0.0.1:${String(port)}`, {
        timeout: 1_000,
      });
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
  }
  throw new Error(`旧版打包应用的 CDP 没有在 60 秒内就绪\n${launchLog()}`);
}

function captureProcessOutput(application: ChildProcess): () => string {
  let output = '';
  const append = (chunk: Buffer): void => {
    output = `${output}${chunk.toString('utf8')}`.slice(-20_000);
  };
  application.stdout?.on('data', append);
  application.stderr?.on('data', append);
  return () => output;
}

function waitForProcessExit(application: ChildProcess): Promise<void> {
  if (application.exitCode !== null || application.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => application.once('close', () => resolve()));
}

async function availablePort(): Promise<number> {
  const server = createNetServer();
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('无法分配打包态 CDP 端口');
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return address.port;
}

function assertBundle(bundle: string, version: string): void {
  execFileSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', bundle], {
    stdio: 'inherit',
  });
  expect(bundleVersion(bundle)).toBe(version);
}

function bundleVersion(bundle: string): string {
  try {
    return execFileSync(
      '/usr/libexec/PlistBuddy',
      ['-c', 'Print :CFBundleShortVersionString', path.join(bundle, 'Contents/Info.plist')],
      { encoding: 'utf8' },
    ).trim();
  } catch {
    return '';
  }
}

function runningBundlePids(executable: string): number[] {
  if (!existsSync(executable)) return [];
  const executablePaths = new Set([executable, realpathSync(executable)]);
  const lines = execFileSync('ps', ['-axo', 'pid=,command='], { encoding: 'utf8' }).split('\n');
  return lines.flatMap((line) => {
    const match = /^\s*(\d+)\s+(.+)$/u.exec(line);
    if (!match) return [];
    const [, pid = '', command = ''] = match;
    return [...executablePaths].some((candidate) => command.startsWith(candidate))
      ? [Number(pid)]
      : [];
  });
}

function assertArtifact(file: string, proof: ArtifactProof): void {
  expect(statSync(file).size).toBe(proof.bytes);
  expect(createHash('sha256').update(readFileSync(file)).digest('hex')).toBe(proof.sha256);
}

function listen(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
}

function closeServer(server: Server): Promise<void> {
  server.closeAllConnections();
  return new Promise((resolve) => server.close(() => resolve()));
}
