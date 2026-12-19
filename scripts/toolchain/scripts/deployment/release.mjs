#!/usr/bin/env node

import { productPaths, codeRoot } from '../product-integration.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { buildRelease, inspectPackage, run } from './release-core.mjs';
import { getRegistration, registrations } from './registrations.mjs';
import { serviceId } from './service-identity.mjs';
import { resolveBuildEnvironment } from './build-environment.mjs';
import { deployEcs, stageEcs } from './ecs.mjs';

const implRoot = codeRoot;
const gitRoot = path.resolve(import.meta.dirname, '../../../..');
const [action, registrationId, ...args] = process.argv.slice(2);

function git(...gitArgs) {
  return execFileSync('git', gitArgs, {
    cwd: gitRoot,
    encoding: 'utf8',
  }).trim();
}

function sourceIdentity() {
  const ref = git('rev-parse', 'HEAD');
  const dirty = git('status', '--porcelain', '--untracked-files=normal');
  if (dirty && process.env.DF_RELEASE_ALLOW_DIRTY !== '1') {
    throw new Error(
      '工作区不干净，不能生成可部署 release；本地结构测试可显式设置 DF_RELEASE_ALLOW_DIRTY=1',
    );
  }
  const stamp = new Date()
    .toISOString()
    .replace(/[-:]/gu, '')
    .replace(/\..+$/u, '')
    .replace('T', '-');
  return {
    ref,
    releaseId: `${stamp}-${ref.slice(0, 12)}${dirty ? '-dirty' : ''}`,
  };
}

export function prepare(id, { skipVerify = false, skipBuild = false, buildEnvironment } = {}) {
  const registration = getRegistration(id);
  const { ref, releaseId } = sourceIdentity();
  const localCommand = ([command, args]) => {
    args = [...args];
    const index = args.indexOf('--dir');
    if (command === 'pnpm' && index >= 0) args[index + 1] = path.resolve(gitRoot, args[index + 1]);
    // The script path in the registry is relative to the repository root, while the command is executed at the product code root. If the path is not resolved to an absolute path, the product prefix will be repeated twice.
    if (command === 'node' && args[0] && !path.isAbsolute(args[0]))
      args[0] = path.resolve(gitRoot, args[0]);
    return [command, args];
  };
  if (!skipVerify) run(...localCommand(registration.verify), { cwd: codeRoot });
  if (!skipBuild) {
    run(...localCommand(registration.build), {
      cwd: codeRoot,
      env: buildEnvironment ?? resolveBuildEnvironment(registration),
    });
  }
  const result = buildRelease({
    registration,
    gitRoot,
    implRoot,
    ref,
    releaseId,
  });
  inspectPackage(result.packagePath);
  process.stdout.write(
    `${JSON.stringify(
      {
        registration: id,
        release: result.releaseRoot,
        package: result.packagePath,
      },
      null,
      2,
    )}\n`,
  );
  return result;
}

function shellQuote(value) {
  return `'${String(value).replaceAll("'", "'\"'\"'")}'`;
}

function ssh(host, script, { capture = false } = {}) {
  const result = spawnSync('ssh', [host, 'bash', '-s'], {
    input: `set -euo pipefail\n${script}\n`,
    encoding: 'utf8',
    stdio: capture ? ['pipe', 'pipe', 'pipe'] : ['pipe', 'inherit', 'inherit'],
  });
  if (result.status !== 0) {
    throw new Error(`远程命令失败：${host}${capture && result.stderr ? `\n${result.stderr}` : ''}`);
  }
  return capture ? result.stdout.trim() : '';
}

/** Shared ordering is executable in local failure tests without SSH or production access. */
export function renderSwitchCommands({
  beforeSwitch = ':',
  drain = ':',
  remove = ':',
  start = ':',
}) {
  return `"$release/bin/migrate"
${beforeSwitch}
${drain}
touch "$rollback_root/processes-touched"
ln -sfn "releases/$release_id" "$app_root/current.next"
mv -Tf "$app_root/current.next" "$app_root/current"
${remove}
${start}`;
}

export const deploymentEvidenceDirectory = (product, root = gitRoot) =>
  path.join(root, productPaths(product, root).artifacts, 'commands', 'deploy');

const stageRoot = (registration) =>
  path.join(gitRoot, productPaths(registration.product, gitRoot).artifacts, 'commands', 'stage');

function assertCleanCandidate(registration, prepared) {
  if (git('status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('生产部署禁止脏工作区，DF_RELEASE_ALLOW_DIRTY 只供本地组装验证');
  }
  const checked = inspectPackage(prepared.packagePath);
  if (
    checked.gitRef !== git('rev-parse', 'HEAD') ||
    checked.product !== registration.product ||
    checked.releaseId !== prepared.manifest.releaseId
  ) {
    throw new Error('已准备 package 与当前候选不一致');
  }
}

/**
 * Preparation: verify, assemble the package, push the two-zone image, and write the candidate credentials that bind to HEAD.
 * No locking, no interaction with services and databases.
 */
export function stage(id, { prepared: existing } = {}) {
  const registration = getRegistration(id, { operation: 'deploy' });
  if (registration.target?.kind !== 'ecs') throw new Error(`只有容器运行面支持预备：${id}`);
  if (git('status', '--porcelain', '--untracked-files=normal')) throw new Error('预备禁止脏工作区');
  const prepared = existing ?? prepare(id);
  assertCleanCandidate(registration, prepared);
  const staged = stageEcs(registration, prepared);
  const record = {
    schemaVersion: 1,
    registration: id,
    product: registration.product,
    ...staged,
    packagePath: prepared.packagePath,
    releaseRoot: prepared.releaseRoot,
    stagedAt: new Date().toISOString(),
  };
  const file = path.join(stageRoot(registration), `${staged.releaseId}.json`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(record, null, 2)}\n`);
  process.stdout.write(`候选凭证：${file}\n`);
  return record;
}

/** Switch to using only the latest credentials for the current HEAD; if none are available, the switch will fail, and no rollback to the live build will occur. */
export function findStaged(registration) {
  const head = git('rev-parse', 'HEAD');
  const root = stageRoot(registration);
  const records = existsSync(root)
    ? readdirSync(root)
        .filter((name) => name.endsWith('.json'))
        .map((name) => JSON.parse(readFileSync(path.join(root, name), 'utf8')))
    : [];
  const record = records
    .filter(
      (item) =>
        item.schemaVersion === 1 &&
        item.product === registration.product &&
        item.ref === head &&
        item.deploymentFingerprint === registration.deploymentFingerprint,
    )
    .sort((a, b) => a.stagedAt.localeCompare(b.stagedAt))
    .at(-1);
  if (!record) throw new Error(`没有绑定当前 HEAD 的候选凭证，须先预备：${head}`);
  if (!existsSync(record.packagePath) || !existsSync(record.releaseRoot))
    throw new Error(`候选凭证的 package 已不在本机，须重新预备：${record.releaseId}`);
  return {
    staged: {
      releaseId: record.releaseId,
      ref: record.ref,
      digest: record.digest,
      deploymentFingerprint: record.deploymentFingerprint,
    },
    prepared: {
      packagePath: record.packagePath,
      releaseRoot: record.releaseRoot,
      manifest: { releaseId: record.releaseId, gitRef: record.ref },
    },
  };
}

export async function deploy(
  id,
  { prepared: existing, transaction, ecs, switchStaged = false } = {},
) {
  const registration = getRegistration(id, { operation: 'deploy' });
  if (git('status', '--porcelain', '--untracked-files=normal')) {
    throw new Error('生产部署禁止脏工作区，DF_RELEASE_ALLOW_DIRTY 只供本地组装验证');
  }
  if (registration.releaseTransaction && !transaction)
    throw new Error('必须从产品发布事务进入部署');
  if (switchStaged && registration.target?.kind !== 'ecs')
    throw new Error(`只有容器运行面支持切换：${id}`);
  const found = switchStaged ? findStaged(registration) : null;
  const prepared = existing ?? found?.prepared ?? prepare(id);
  assertCleanCandidate(registration, prepared);
  // For container operation details (the deployment configuration), no SSH is required. Information regarding images, migration tasks, and service updates can be found in ecs.mjs.
  if (registration.target?.kind === 'ecs') {
    return deployEcs(registration, prepared, {
      ...ecs,
      transaction,
      staged: found?.staged ?? null,
      evidenceRoot: deploymentEvidenceDirectory(registration.product),
    });
  }
  const releaseId = prepared.manifest.releaseId;
  const host = registration.host;
  const appRoot = registration.deploymentRoot;
  const remotePackage = `/tmp/${registration.id}-${releaseId}.tgz`;
  const lock = `/tmp/df-deploy-${registration.product}.lock`;
  const packageRequiredKiB = Math.ceil(statSync(prepared.packagePath).size / 1024) * 2;
  const releaseRequiredKiB =
    Number.parseInt(
      execFileSync('du', ['-sk', prepared.releaseRoot], {
        encoding: 'utf8',
      }),
      10,
    ) * 2;
  const processNames = registration.processes
    .filter((process) => process.managed !== false)
    .map((process) => serviceId(registration, process));
  const legacyProcessNames = registration.processes
    .filter((process) => process.managed !== false && process.legacyName)
    .map((process) => process.legacyName);
  const processNamesToDelete = [...new Set([...processNames, ...legacyProcessNames])];
  const requiredChecks = Object.entries(registration.apps)
    .filter(([, app]) => app.environment)
    .map(([appName, app]) => {
      const aggregate = Object.keys(registration.apps).length > 1;
      const config = aggregate ? `config/${appName}/prod.private.env` : 'config/prod.private.env';
      const names = app.requiredEnv ?? [];
      const check = names
        .map((name) => `test -n "\${${name}:-}" || { echo "缺少生产变量：${name}" >&2; exit 1; }`)
        .join('\n');
      return `test -f "$candidate/${config}"
sops decrypt "$candidate/${config}" >/dev/null
sops exec-env "$candidate/${config}" ${shellQuote(`bash -c ${shellQuote(check || ':')}`)}`;
    })
    .join('\n');
  const nginxFiles = (registration.nginx ?? []).map((file) => path.basename(file));
  const nginxSite = (file) => registration.nginxSiteNames?.[file] ?? file.replace(/\.conf$/u, '');
  const nginxBackup = nginxFiles
    .map(
      (file) => `site=${shellQuote(nginxSite(file))}
if sudo test -f "/etc/nginx/sites-available/$site"; then
  sudo cp "/etc/nginx/sites-available/$site" "$rollback_root/nginx-$site"
fi`,
    )
    .join('\n');
  const nginxInstall = nginxFiles
    .map(
      (file) => `site=${shellQuote(nginxSite(file))}
sudo install -o root -g root -m 0644 "$release/bin/nginx/${file}" "/etc/nginx/sites-available/$site"
sudo ln -sfn "/etc/nginx/sites-available/$site" "/etc/nginx/sites-enabled/$site"`,
    )
    .join('\n');
  const nginxRollback = nginxFiles
    .map(
      (file) => `site=${shellQuote(nginxSite(file))}
if test -f "$rollback_root/nginx-$site"; then
  sudo cp "$rollback_root/nginx-$site" "/etc/nginx/sites-available/$site"
else
  sudo rm -f "/etc/nginx/sites-enabled/$site" "/etc/nginx/sites-available/$site"
fi`,
    )
    .join('\n');
  const deleteProcesses = processNamesToDelete.length
    ? processNamesToDelete
        .map((name) => `pm2 delete ${shellQuote(name)} >/dev/null 2>&1 || true`)
        .join('\n')
    : ':';
  const candidateOnline = processNames.length
    ? processNames.map((name) => `test "$(pm2 pid ${shellQuote(name)})" -gt 0`).join(' && ')
    : 'true';
  const startCandidate = processNames.length
    ? 'pm2 start "$release/bin/ecosystem.config.cjs"'
    : ':';
  const startPrevious = processNames.length
    ? 'pm2 start "$app_root/current/bin/ecosystem.config.cjs"'
    : ':';
  const drainBeforeSwitch = registration.inFlightWork
    ? 'if test -n "$previous"; then "$app_root/current/bin/drain"; fi'
    : ':';
  const rollbackRoot = `${lock}/rollback`;
  const restore = `if test -d /opt/node/current/bin; then export PATH="/opt/node/current/bin:$PATH"; fi
app_root=${shellQuote(appRoot)}
release=${shellQuote(`${appRoot}/releases/${releaseId}`)}
rollback_root=${shellQuote(rollbackRoot)}
if test -f "$rollback_root/completed"; then exit 0; fi
previous="$(cat "$rollback_root/previous")"
if test -f "$rollback_root/processes-touched"; then
  ${deleteProcesses}
fi
${transaction?.recoverBeforeRestart ?? ':'}
if test -f "$rollback_root/processes-touched"; then
if test -n "$previous"; then
  ln -sfn "$previous" "$app_root/current.rollback"
  mv -Tf "$app_root/current.rollback" "$app_root/current"
  ${startPrevious}
else
  rm -f "$app_root/current"
fi
fi
if test -f "$rollback_root/nginx-touched"; then
  ${nginxRollback || ':'}
  sudo nginx -t && sudo systemctl reload nginx
fi
${transaction?.afterRecovery ?? ':'}
if test -n "$previous"; then
  healthy=no
  for attempt in $(seq 1 30); do
    if "$app_root/current/bin/healthcheck"; then healthy=yes; break; fi
    sleep 1
  done
  test "$healthy" = yes
fi
${registration.tenantChecks.join('\n')}
pm2 save >/dev/null 2>&1
touch "$rollback_root/completed"`;
  let locked = false;
  let recovered = false;
  const startedAt = new Date().toISOString();
  let status = 'failed';
  let detail = null;
  try {
    ssh(
      host,
      `if test -d /opt/node/current/bin; then export PATH="/opt/node/current/bin:$PATH"; fi
mountpoint -q /data
command -v sops >/dev/null
command -v sha256sum >/dev/null
command -v node >/dev/null
test -d /var/log/deepflywheel
test -w /var/log/deepflywheel
test ! -e ${shellQuote(lock)}
mkdir -m 700 ${shellQuote(lock)}
trap ${shellQuote(`rmdir ${shellQuote(lock)}`)} ERR
test "$(df -Pk /tmp | awk 'NR == 2 {print $4}')" -ge ${packageRequiredKiB}
test "$(df -Pk /data | awk 'NR == 2 {print $4}')" -ge ${releaseRequiredKiB}
trap - ERR`,
    );
    locked = true;
    run('scp', ['-q', prepared.packagePath, `${host}:${remotePackage}`], {
      cwd: gitRoot,
    });
    ssh(
      host,
      `if test -d /opt/node/current/bin; then export PATH="/opt/node/current/bin:$PATH"; fi
app_root=${shellQuote(appRoot)}
release_id=${shellQuote(releaseId)}
package=${shellQuote(remotePackage)}
candidate="$app_root/.incoming-$release_id"
release="$app_root/releases/$release_id"
rollback_root=${shellQuote(`${lock}/rollback`)}
mkdir -p "$app_root/releases" "$rollback_root"
printf '%s\\n' ${shellQuote(prepared.manifest.gitRef)} > ${shellQuote(`${lock}/candidate-head`)}
test ! -e "$release"
rm -rf "$candidate"
mkdir "$candidate"
tar -xzf "$package" -C "$candidate"
cd "$candidate"
sha256sum -c checksums.sha256 >/dev/null
node bin/verify-links.mjs .
node -e "const m=require(process.argv[1]);if(m.schemaVersion!==1||m.stage!=='prod'||m.releaseId!==process.argv[2]||m.product!==process.argv[3]||m.platform!=='linux-x64'||m.entry!=='bin/start')process.exit(1)" "$candidate/manifest.json" "$release_id" ${shellQuote(registration.product)}
${requiredChecks}
mv "$candidate" "$release"
previous="$(readlink "$app_root/current" 2>/dev/null || true)"
printf '%s\\n' "$previous" > "$rollback_root/previous"
${transaction?.assertPrevious ?? ':'}
printf '%s\\n' ${shellQuote(`#!/usr/bin/env bash\nset -euo pipefail\n${restore}`)} > "$rollback_root/run.sh"
rollback() {
  code=$?
  trap - ERR
  bash "$rollback_root/run.sh" || echo '恢复失败，保留部署锁与现场' >&2
  exit "$code"
}
trap rollback ERR
${transaction?.beforeNginx ?? ':'}
${
  transaction?.beforeNginx
    ? `${nginxBackup || ':'}
${nginxFiles.length ? 'touch "$rollback_root/nginx-touched"' : ':'}
${nginxInstall || ':'}
${nginxFiles.length ? 'sudo nginx -t && sudo systemctl reload nginx' : ':'}`
    : ':'
}
${transaction?.beforeMigrate ?? ':'}
${renderSwitchCommands({
  beforeSwitch: transaction?.beforeSwitch,
  drain: drainBeforeSwitch,
  remove: deleteProcesses,
  start: startCandidate,
})}
${
  !transaction?.beforeNginx
    ? `${nginxBackup || ':'}
${nginxFiles.length ? 'touch "$rollback_root/nginx-touched"' : ':'}
${nginxInstall || ':'}
${nginxFiles.length ? 'sudo nginx -t && sudo systemctl reload nginx' : ':'}`
    : ':'
}
healthy=no
for attempt in $(seq 1 30); do
  if ${candidateOnline} && "$release/bin/healthcheck"; then
    healthy=yes
    break
  fi
  sleep 1
done
test "$healthy" = yes
${registration.tenantChecks.join('\n')}
pm2 save >/dev/null 2>&1 || true
trap - ERR
rm -f "$package"
`,
    );
    await transaction?.verify?.(prepared);
    await transaction?.commit?.(prepared);
    if (registration.pruneReleases !== false)
      ssh(
        host,
        `cd ${shellQuote(`${appRoot}/releases`)}
find . -mindepth 1 -maxdepth 1 -type d -printf '%T@ %p\\n' | sort -nr | awk 'NR>3 {print $2}' | xargs -r rm -rf`,
      );
    status = 'succeeded';
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
    if (locked && (transaction?.canRollback?.() ?? true)) {
      try {
        ssh(
          host,
          `if test -f ${shellQuote(`${rollbackRoot}/run.sh`)}; then bash ${shellQuote(`${rollbackRoot}/run.sh`)}; fi`,
        );
        await transaction?.onRecovered?.();
        recovered = true;
      } catch {
        detail += '；恢复失败，部署锁与现场已保留';
      }
    }
    throw new Error(detail, { cause: error });
  } finally {
    if (locked && (status === 'succeeded' || recovered)) {
      try {
        ssh(host, `rm -rf ${shellQuote(lock)}`);
      } catch {
        process.stderr.write(`部署锁清理失败：${host}:${lock}\n`);
      }
    }
    const evidenceRoot = deploymentEvidenceDirectory(registration.product);
    mkdirSync(evidenceRoot, { recursive: true });
    writeFileSync(
      path.join(evidenceRoot, `${releaseId}.json`),
      `${JSON.stringify(
        {
          schemaVersion: 1,
          registration: id,
          product: registration.product,
          services: processNames,
          host,
          ref: prepared.manifest.gitRef,
          releaseId,
          startedAt,
          finishedAt: new Date().toISOString(),
          status,
          recovered,
          detail,
        },
        null,
        2,
      )}\n`,
    );
  }
}

function usage() {
  process.stderr.write(
    `Usage:
  release.mjs list
  release.mjs prepare <registration> [--skip-verify] [--skip-build]
  release.mjs verify-package <package.tgz>
  release.mjs deploy <registration> [--stage | --switch]
`,
  );
}

async function main() {
  if (action === 'list') {
    process.stdout.write(`${Object.keys(registrations).join('\n')}\n`);
  } else if (action === 'prepare' && registrationId) {
    prepare(registrationId, {
      skipVerify: args.includes('--skip-verify'),
      skipBuild: args.includes('--skip-build'),
    });
  } else if (action === 'verify-package' && registrationId) {
    process.stdout.write(
      `${JSON.stringify(inspectPackage(path.resolve(registrationId)), null, 2)}\n`,
    );
  } else if (action === 'deploy' && registrationId) {
    const registration = getRegistration(registrationId);
    if (registration.releaseTransaction) {
      const { runRelease } = await import(pathToFileURL(registration.releaseTransaction).href);
      await runRelease(args);
    } else if (args.includes('--stage')) stage(registrationId);
    else await deploy(registrationId, { switchStaged: args.includes('--switch') });
  } else {
    usage();
    process.exitCode = 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  // Product transactions will reuse this module; complete the module evaluation first to avoid mutual waiting between dynamic imports and top-level await.
  main().catch((error) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
