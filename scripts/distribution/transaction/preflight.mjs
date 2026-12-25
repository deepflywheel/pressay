import { spawn } from 'node:child_process';
import { readPcmWav } from '../../../apps/server/scripts/lib/probe-wav.mts';
import { createServer } from 'node:net';
import { cpus, loadavg } from 'node:os';

/**
 * Release Pre-check: A check performed before a long task starts to identify conditions that may cause interruptions or force a rerun during the process.
 * Each task is parallel and time-limited; failure does not cause a short circuit. List all issues and solutions at once, and complete them before proceeding to the next task.
 */
export function checkProbeAudio(audio, commandAudio) {
  if (!audio || !commandAudio) throw new Error('缺少录音');
  if (readPcmWav(audio).pcm.length < 32000) throw new Error('探针音频不足 1 秒');
  readPcmWav(commandAudio);
}

export const PREFLIGHT_TIMEOUT_MS = 60_000;

/** Asynchronous child process: When checking items in parallel, the event loop does not block; if a timeout occurs, the process is terminated and counted as a failure. */
export function exec(command, args, { cwd, env, timeoutMs = PREFLIGHT_TIMEOUT_MS } = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '',
      stderr = '',
      timedOut = false;
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk;
    });
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.on('error', (error) => {
      clearTimeout(timer);
      resolve({ status: null, stdout, stderr: String(error.message), timedOut });
    });
    child.on('close', (status) => {
      clearTimeout(timer);
      resolve({ status, stdout: stdout.trim(), stderr: stderr.trim(), timedOut });
    });
  });
}

async function mustExec(command, args, options) {
  const result = await exec(command, args, options);
  if (result.timedOut)
    throw new Error(
      `${command} 超时（${Math.round((options?.timeoutMs ?? PREFLIGHT_TIMEOUT_MS) / 1000)} 秒）`,
    );
  if (result.status !== 0)
    throw new Error(
      `${command} 失败（${result.status}）：${(result.stderr || result.stdout).split('\n').slice(-3).join(' ')}`,
    );
  return result.stdout;
}

function portFree(port) {
  return new Promise((resolve) => {
    const server = createServer();
    server.once('error', () => resolve(false));
    server.listen(port, '127.0.0.1', () => server.close(() => resolve(true)));
  });
}

function withTimeout(promise, timeoutMs) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(
        () => reject(new Error(`检查超时（${Math.round(timeoutMs / 1000)} 秒）`)),
        timeoutMs,
      );
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Asynchronous tasks are executed concurrently; blocking tasks (which use synchronous AWS CLI to read from the production environment and write to the storage) are executed in sequence after the asynchronous tasks are completed.
 * Otherwise, synchronous calls can block the event loop, causing timers of parallel tasks to misjudge timeouts. Each task should report its own issues and fixations, and should not skip to the next task due to the failure of the previous one.
 */
export async function runPreflight(checks, { timeoutMs = PREFLIGHT_TIMEOUT_MS } = {}) {
  const started = Date.now();
  const attempt = async (check) => {
    try {
      await (check.blocking
        ? Promise.resolve().then(check.run)
        : withTimeout(Promise.resolve().then(check.run), check.timeoutMs ?? timeoutMs));
      return { name: check.name, ok: true };
    } catch (error) {
      return { name: check.name, ok: false, problem: error.message, fix: check.fix };
    }
  };
  const results = await Promise.all(checks.filter((check) => !check.blocking).map(attempt));
  for (const check of checks.filter((check) => check.blocking)) results.push(await attempt(check));
  const order = new Map(checks.map((check, index) => [check.name, index]));
  results.sort((a, b) => order.get(a.name) - order.get(b.name));
  return {
    passed: results.filter((r) => r.ok).map((r) => r.name),
    failures: results.filter((r) => !r.ok),
    elapsedMs: Date.now() - started,
  };
}

export function formatPreflight(report) {
  const lines = [
    `[前置检查] ${report.passed.length + report.failures.length} 项，失败 ${report.failures.length} 项，用时 ${(report.elapsedMs / 1000).toFixed(1)} 秒`,
  ];
  for (const f of report.failures) lines.push(`- ✗ ${f.name}：${f.problem}\n  修法：${f.fix}`);
  if (report.failures.length === 0) lines.push('- ✓ 全部通过');
  return lines.join('\n');
}

export function assertPreflight(report) {
  if (report.failures.length)
    throw new Error(`发布前置检查未通过，未开始任何长任务：\n${formatPreflight(report)}`);
}

const clientPlatformsOf = (scope) => ['macos', 'windows', 'android'].filter((p) => scope[p]);

/**
 * Select check items by phase and scope. Deps are injected with real implementations by the release process, and test injections are used for substitutes.
 * Phases determine which prerequisites will be used after that phase: init and prepare are checked all the way, while run is only checked if it is still needed at the end.
 * Signature credentials are only checked for platforms that are still being built: platforms that are already preparedAt in the manifest are not signed again, and re-entry of prepare is not blocked due to session expiration.
 */
export function releaseChecks(
  { stage, scope, version, head, dirty, audio, commandAudio, manifest },
  deps,
) {
  const clients = clientPlatformsOf(scope);
  const unsigned = clients.filter((platform) => !manifest?.[platform]?.preparedAt);
  const building = stage === 'init' || stage === 'prepare';
  const checks = [
    {
      name: '源码干净',
      fix: '提交或清理工作区后重跑；发布只认干净 HEAD。',
      run: () => {
        if (dirty) throw new Error('工作区有未提交改动');
      },
    },
    {
      name: 'Git 远端',
      fix: '先推送候选，确认 origin 有直接指向该 HEAD 的分支或标签。',
      run: () => deps.gitRemote(head),
    },
    {
      name: 'AWS 凭据（JS SDK）',
      fix: '执行 aws sso login --profile $AWS_PROFILE；CLI 有角色缓存，CLI 能用不代表 SDK 能用。',
      run: () => deps.awsSdkCredentials(),
    },
    scope.backend
      ? {
          name: '现网回滚镜像',
          blocking: true,
          fix: '核对 ECS 任务修订和 ECR 镜像摘要，现网改变后重新演练。',
          run: async () => {
            const runtime = await deps.productionRuntime();
            if (
              !/^sha256:[a-f0-9]{64}$/u.test(runtime.digest) ||
              !runtime.taskDefinition ||
              !/^[a-f0-9]{40}$/u.test(runtime.gitRef) ||
              !runtime.releaseId ||
              (manifest &&
                (manifest.rollbackTaskDefinition !== runtime.taskDefinition ||
                  manifest.rollbackRelease !== runtime.releaseId ||
                  manifest.previousHead !== runtime.gitRef ||
                  manifest.rollbackDigest !== runtime.digest))
            )
              throw new Error('回滚镜像信息缺失或已变化');
          },
        }
      : {
          name: '现网提交是候选祖先',
          blocking: true,
          fix: '把现网提交并入候选（git merge -s ours <现网提交>），内容不变；发布收尾合回 main 时不得丢掉它。现网提交只在拆仓前的仓库里时，由父仓库声明拆分基线（DF_PRESSAY_BASELINE_ROOT 与 DF_PRESSAY_HISTORICAL_PATHS 的 splitRef／splitRoot），不得把那段历史并入本仓库。',
          run: async () => {
            const previous = await deps.productionHead();
            if (!(await deps.isAncestor(previous, head)))
              throw new Error(`现网 ${previous.slice(0, 9)} 不是候选 ${head.slice(0, 9)} 的祖先`);
          },
        },
    {
      name: '生产登录会话',
      fix: '检查发布探针专用会话和 /me 响应，不读取桌面登录状态。',
      run: () => deps.productionLogin(),
    },
  ];
  if (clients.length) {
    checks.push({
      name: '客户端版本号可用',
      blocking: true,
      fix: '版本目录已被其他候选占用或不高于已激活版本时，升版本号后重新 init。',
      run: () => deps.clientVersions(version, head, scope),
    });
  }
  if (scope.backend || stage === 'run') {
    checks.push(
      {
        name: '部署锁空闲',
        blocking: true,
        fix: '确认没有其他发布在进行；残留锁按 Runbook 核对持有者后释放。',
        run: () => deps.deployLockFree(),
      },
      {
        name: '现网服务稳定',
        blocking: true,
        fix: '等现网服务只剩一个部署且目标组有健康目标后再开跑。',
        run: () => deps.productionRuntimeStable(),
      },
    );
  }
  if (building) {
    // The website routing collection is written into the KVS during the prepare phase; once it is full, the release stops midway, and operations such as pointer flipping and rollback are also hindered.
    if (scope.web || scope.backend) {
      checks.push({
        name: 'KVS 容量',
        blocking: true,
        fix: '按 Runbook「KVS 容量」删掉旧官网 release 的路由键后重跑。',
        run: () => deps.kvsCapacity(Boolean(manifest?.web?.releaseId)),
      });
    }
    for (const platform of unsigned) {
      checks.push({
        name: `${platform} 签名凭据`,
        timeoutMs: platform === 'windows' ? 150_000 : undefined,
        fix: {
          macos: '解锁专用签名 Keychain 并确认公证档案可用。',
          windows:
            '确认 Windows 执行机在线、不丢包，并在执行机重连 SimplySign Desktop（私钥要能真签名）。',
          android: '确认 release key 可解析。',
        }[platform],
        run: () => deps.signing(platform),
      });
    }
    if (scope.windows) {
      checks.push({
        name: 'Windows 上一正式版可下载',
        blocking: true,
        fix: '确认公网版本目录有上一已激活版本的安装包与 .sha256（实际产物验收要装它）。',
        run: () => deps.previousWindowsInstaller(version),
      });
    }
    checks.push(
      ...(process.platform !== 'win32' || scope.ios
        ? [
            {
              name: 'CocoaPods',
              fix: '让 PATH 里第一个 pod 可执行（去掉失效的 gems/*/bin），默认门禁的移动端验证要用。',
              run: () =>
                mustExec('pod', ['--version'], {
                  env: { LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' },
                }),
            },
          ]
        : []),
      {
        name: 'Docker',
        fix: '启动 Docker Desktop；数据库集成测试与 dev 冒烟要用。',
        run: () => mustExec('docker', ['info']),
      },
      {
        name: 'dev 冒烟端口空闲',
        fix: '停掉本机开发栈（pnpm run pressay:dev:stop）或占用这些端口的进程。',
        run: async () => {
          const busy = [];
          for (const port of deps.devPorts) if (!(await portFree(port))) busy.push(port);
          if (busy.length) throw new Error(`端口被占用：${busy.join('、')}`);
        },
      },
    );
  }
  if (stage === 'run') {
    checks.push({
      name: '生产探针录音',
      fix: 'run 需要 --audio 与 --command-audio 两段 16 kHz 单声道 PCM16 WAV。',
      run: () => checkProbeAudio(audio, commandAudio),
    });
  }
  return checks;
}

/** Local load only alerts without interception: Most timeout failures are due to CPU contention. Other heavy tasks should be stopped before starting the process. */
export function loadWarning() {
  const [one] = loadavg();
  const cores = cpus().length;
  return one > cores
    ? `本机 1 分钟负载 ${one.toFixed(1)}，超过核数 ${cores}；门禁里的限时用例容易超时，建议先停掉其他重任务。`
    : null;
}

export { mustExec };
