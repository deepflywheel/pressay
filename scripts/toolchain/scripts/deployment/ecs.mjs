// ECS runtime-side publish primitive (the release procedure).
// Only use AWS CLI with a standard credential chain, without reading or writing any key variables; all resource identifiers are taken from the CloudFormation stack output.
// Registration only registers stack names and regions, without hardcoding ARNs, bucket names, or endpoints.

import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

/** Default executor: Returns stdout; in case of failure, only reports the command name and stderr summary, without displaying the values of parameters. */
export function createAwsRunner({ command = 'aws', env = process.env } = {}) {
  return (args, { region, input, json = true } = {}) => {
    const fullArgs = [
      ...args,
      ...(region ? ['--region', region] : []),
      ...(json ? ['--output', 'json'] : []),
    ];
    const result = spawnSync(command, fullArgs, {
      encoding: 'utf8',
      input,
      env,
      maxBuffer: 64 * 1024 * 1024,
    });
    if (result.error || result.status !== 0) {
      const summary = (result.stderr || result.error?.message || '')
        .trim()
        .split('\n')
        .slice(-3)
        .join(' ');
      throw new Error(`aws ${args.slice(0, 2).join(' ')} 失败${summary ? `：${summary}` : ''}`);
    }
    if (!json) return result.stdout;
    return result.stdout.trim() ? JSON.parse(result.stdout) : null;
  };
}

/** The stack output is {OutputKey: OutputValue}; failure occurs if the stack is empty or the key is missing, no resource guessing is performed. */
export function stackOutputs(aws, { name: given, stack: registered, region }, requiredKeys = []) {
  // Registration uses the stack name `stack`; `name` is reserved for the direct caller.
  const name = given ?? registered;
  const described = aws(['cloudformation', 'describe-stacks', '--stack-name', name], { region });
  const stack = described?.Stacks?.[0];
  if (
    !stack ||
    !/_COMPLETE$/u.test(stack.StackStatus) ||
    /ROLLBACK|DELETE/u.test(stack.StackStatus)
  ) {
    throw new Error(`栈不可用：${region}/${name}`);
  }
  const outputs = Object.fromEntries(
    (stack.Outputs ?? []).map((o) => [o.OutputKey, o.OutputValue]),
  );
  const missing = requiredKeys.filter((key) => !outputs[key]);
  if (missing.length) throw new Error(`栈 ${region}/${name} 缺少输出：${missing.join(', ')}`);
  return outputs;
}

function conditionalUnlock(aws, { bucket, key, region }, etag) {
  if (!etag || etag === '*') throw new Error('Missing deployment lock ETag');
  return () =>
    aws(['s3api', 'delete-object', '--bucket', bucket, '--key', key, '--if-match', etag], {
      region,
    });
}

export function resumeLock(aws, target, { head, lockId }) {
  if (!lockId || !head) throw new Error('Missing deployment lock identity');
  const lock = aws(['s3api', 'head-object', '--bucket', target.bucket, '--key', target.key], {
    region: target.region,
  });
  if (lock.Metadata?.attempt !== lockId || lock.Metadata?.ref !== head)
    throw new Error('Deployment lock belongs to another attempt');
  return conditionalUnlock(aws, target, lock.ETag);
}

/** S3 Conditional Write Lock: Fails if the same lock object already exists, and never overwrites another's lock. */
export function acquireLock(aws, { bucket, key, region }, owner) {
  const dir = mkdtempSync(path.join(tmpdir(), 'df-ecs-lock-'));
  try {
    const body = path.join(dir, 'lock.json');
    writeFileSync(body, `${JSON.stringify(owner)}\n`);
    const result = aws(
      [
        's3api',
        'put-object',
        '--bucket',
        bucket,
        '--key',
        key,
        '--body',
        body,
        ...(owner.lockId ? ['--metadata', `attempt=${owner.lockId},ref=${owner.ref}`] : []),
        '--if-none-match',
        '*',
      ],
      { region },
    );
    return conditionalUnlock(aws, { bucket, key, region }, result.ETag);
  } catch (error) {
    throw new Error(`部署锁已被占用或无法写入：s3://${bucket}/${key}`, { cause: error });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const readOnlyTaskDefinitionFields = [
  'taskDefinitionArn',
  'revision',
  'status',
  'requiresAttributes',
  'compatibilities',
  'registeredAt',
  'registeredBy',
  'deregisteredAt',
];

/**
 * Only the image is replaced with the current revision as the template; the rest (ENV override, roles, stopTimeout) follow the values defined in the stack.
 * Containers that reference the same old image as the registration container are different processes of the same release (such as the entry and three ends using the same image). Replace them together.
 */
export function nextTaskDefinition(current, { container, image }) {
  const next = structuredClone(current);
  for (const field of readOnlyTaskDefinitionFields) delete next[field];
  const target = next.containerDefinitions?.find((c) => c.name === container);
  if (!target) throw new Error(`任务定义缺少容器：${container}`);
  const previous = target.image;
  for (const definition of next.containerDefinitions) {
    if (definition.image === previous) definition.image = image;
  }
  return next;
}

export function registerImage(aws, { region, family, container }, image) {
  const current = aws(['ecs', 'describe-task-definition', '--task-definition', family], {
    region,
  }).taskDefinition;
  const input = JSON.stringify(nextTaskDefinition(current, { container, image }));
  const registered = aws(['ecs', 'register-task-definition', '--cli-input-json', input], {
    region,
  });
  return registered.taskDefinition.taskDefinitionArn;
}

export function serviceState(aws, { region, cluster, service }) {
  const described = aws(['ecs', 'describe-services', '--cluster', cluster, '--services', service], {
    region,
  });
  const found = described?.services?.[0];
  if (!found || found.status !== 'ACTIVE')
    throw new Error(`ECS 服务不可用：${region}/${cluster}/${service}`);
  return {
    taskDefinition: found.taskDefinition,
    desiredCount: found.desiredCount,
    network: found.networkConfiguration,
  };
}

/** One-time tasks (migrations, data recovery): Same network, same task definition, only commands are executed; exit code is either 0 or failure. */
export function runOneOff(
  aws,
  { region, cluster, container },
  { taskDefinition, network, command },
) {
  const overrides = JSON.stringify({ containerOverrides: [{ name: container, command }] });
  const started = aws(
    [
      'ecs',
      'run-task',
      '--cluster',
      cluster,
      '--launch-type',
      'FARGATE',
      '--task-definition',
      taskDefinition,
      '--network-configuration',
      JSON.stringify(network),
      '--overrides',
      overrides,
      '--started-by',
      'df-deploy',
    ],
    { region },
  );
  const taskArn = started?.tasks?.[0]?.taskArn;
  if (!taskArn)
    throw new Error(
      `一次性任务未能启动：${(started?.failures ?? []).map((f) => f.reason).join(', ')}`,
    );
  aws(['ecs', 'wait', 'tasks-stopped', '--cluster', cluster, '--tasks', taskArn], {
    region,
    json: false,
  });
  const task = aws(['ecs', 'describe-tasks', '--cluster', cluster, '--tasks', taskArn], { region })
    .tasks[0];
  const exit = task.containers.find((c) => c.name === container)?.exitCode;
  if (exit !== 0)
    throw new Error(
      `一次性任务失败（${command.join(' ')}）：exit=${exit ?? 'none'} ${task.stoppedReason ?? ''}`.trim(),
    );
  return taskArn;
}

export function rollService(aws, { region, cluster, service }, { taskDefinition, desiredCount }) {
  aws(
    [
      'ecs',
      'update-service',
      '--cluster',
      cluster,
      '--service',
      service,
      '--task-definition',
      taskDefinition,
      ...(desiredCount === undefined ? [] : ['--desired-count', String(desiredCount)]),
    ],
    { region },
  );
  aws(['ecs', 'wait', 'services-stable', '--cluster', cluster, '--services', service], {
    region,
    json: false,
  });
  const state = serviceState(aws, { region, cluster, service });
  if (state.taskDefinition !== taskDefinition) throw new Error(`服务未稳定在目标修订：${service}`);
  return state;
}

/**
 * Build the image using the prepared release package: The build context is the directory where the package is located. The Dockerfile only contains the ADD command for the tgz file.
 * Both the release ID and the `git-<sha>` tags cannot be overwritten. The current version revision can be traced back to the complete Git reference based on the digest.
 */
/**
 * Git tags include build time: repository tags cannot be overwritten. Rebuilding the same commit (retrying after a release fails) will be rejected if `git-<sha>` is used.
 * Release ID, in the format of `<YYYYMMDD-HHMMSS>-<sha12>`, indicating the time period.
 */
export function gitTag(gitRef, releaseId) {
  const stamp = /^([0-9]{8}-[0-9]{6})-/u.exec(releaseId)?.[1];
  if (!/^[a-f0-9]{40}$/u.test(gitRef) || !stamp)
    throw new Error(`无法生成 Git 镜像标签：${gitRef} ${releaseId}`);
  return `git-${gitRef}-${stamp}`;
}

/**
 * `mirrors` refers to other repositories such as the backup area ({ region, repositoryUri }): The same manifest is pushed during the same buildx.
 * All repositories receive the same summary, without relying on ECR replication.
 */
export function buildAndPushImage(
  aws,
  {
    region,
    repositoryUri,
    dockerfile,
    packagePath,
    releaseId,
    gitRef,
    deploymentFingerprint,
    mirrors = [],
  },
  { spawn = spawnSync, docker = 'docker' } = {},
) {
  const labels = [releaseId, gitTag(gitRef, releaseId)];
  if (deploymentFingerprint) labels.push(`deployment-${deploymentFingerprint}-${releaseId}`);
  for (const destination of [{ region, repositoryUri }, ...mirrors]) {
    const registry = destination.repositoryUri.split('/')[0];
    const password = aws(['ecr', 'get-login-password'], {
      region: destination.region,
      json: false,
    });
    const login = spawn(docker, ['login', '--username', 'AWS', '--password-stdin', registry], {
      input: password,
      encoding: 'utf8',
    });
    if (login.status !== 0) throw new Error(`ECR 登录失败：${registry}`);
  }
  const tags = [repositoryUri, ...mirrors.map((mirror) => mirror.repositoryUri)].flatMap((uri) =>
    labels.flatMap((label) => ['--tag', `${uri}:${label}`]),
  );
  const build = spawn(
    docker,
    [
      'buildx',
      'build',
      '--platform',
      'linux/amd64',
      '--provenance=false',
      '--file',
      dockerfile,
      '--build-arg',
      `RELEASE_PACKAGE=${path.basename(packagePath)}`,
      '--build-arg',
      `RELEASE_ID=${releaseId}`,
      '--build-arg',
      `GIT_REF=${gitRef}`,
      ...tags,
      '--push',
      path.dirname(packagePath),
    ],
    { stdio: 'inherit' },
  );
  if (build.status !== 0) throw new Error('镜像构建或推送失败');
  const repositoryName = repositoryUri.split('/').slice(1).join('/');
  const images = aws(
    [
      'ecr',
      'describe-images',
      '--repository-name',
      repositoryName,
      '--image-ids',
      `imageTag=${releaseId}`,
    ],
    { region },
  );
  const digest = images?.imageDetails?.[0]?.imageDigest;
  if (!digest) throw new Error(`ECR 未找到镜像：${releaseId}`);
  return { digest, image: `${repositoryUri}@${digest}` };
}

/** On-line revision corresponding to release: Task definitions refer to the image by digest, and the tag records the release ID and the complete Git ref. */
export function runtimeRelease(aws, { region, repositoryName }, taskDefinitionArn, container) {
  const definition = aws(
    ['ecs', 'describe-task-definition', '--task-definition', taskDefinitionArn],
    { region },
  ).taskDefinition;
  const image = definition.containerDefinitions.find((c) => c.name === container)?.image ?? '';
  const digest = /@(sha256:[a-f0-9]{64})$/u.exec(image)?.[1];
  if (!digest) throw new Error(`现网任务定义未按 digest 引用镜像：${taskDefinitionArn}`);
  const tags =
    aws(
      [
        'ecr',
        'describe-images',
        '--repository-name',
        repositoryName,
        '--image-ids',
        `imageDigest=${digest}`,
      ],
      { region },
    )?.imageDetails?.[0]?.imageTags ?? [];
  const releaseId = tags.find((tag) => /^[0-9]{8}-[0-9]{6}-[a-f0-9]{12}$/u.test(tag));
  const gitRef = tags
    .map((tag) => /^git-([a-f0-9]{40})-[0-9]{8}-[0-9]{6}$/u.exec(tag)?.[1])
    .find(Boolean);
  if (!releaseId || !gitRef) throw new Error(`现网镜像缺少 release 或 Git 标签：${digest}`);
  const deploymentFingerprint = tags
    .map((tag) => /^deployment-([a-f0-9]{64})-(.+)$/u.exec(tag))
    .find((match) => match?.[2] === releaseId)?.[1];
  return {
    releaseId,
    gitRef,
    digest,
    taskDefinition: taskDefinitionArn,
    ...(deploymentFingerprint ? { deploymentFingerprint } : {}),
  };
}

/** The backup zone repository is filled by ECR cross-zone replication; no revisions of the backup zone are registered before the same digest appears. */
export function waitForReplica(
  aws,
  { region, repositoryName },
  digest,
  { attempts = 60, sleepMs = 5_000 } = {},
) {
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    try {
      const found = aws(
        [
          'ecr',
          'describe-images',
          '--repository-name',
          repositoryName,
          '--image-ids',
          `imageDigest=${digest}`,
        ],
        { region },
      );
      if (found?.imageDetails?.length) return;
    } catch {
      // Copying the file that has not yet arrived, describe-images reports ImageNotFound, continue waiting.
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, sleepMs);
  }
  throw new Error(`备用区 ECR 未在预期时间内收到镜像：${region}`);
}

const shellQuote = (value) => `'${String(value).replaceAll("'", "'\"'\"'")}'`;

/** All resource identifiers are derived from the stack output; the backup service stack does not exist in normal circumstances, and only its region and repository copies are parsed. */
export function resolveEcsTarget(aws, registration) {
  const target = registration.target;
  if (target?.kind !== 'ecs') throw new Error(`registration 不是容器运行面：${registration.id}`);
  // The backup repository stack has been registered, which means the backup is pushed to the backup area (delivery step 4). Otherwise, the backup repository is populated by ECR.
  const pushedStandby = target.standby?.repository;
  const repository = stackOutputs(
    aws,
    target.repository,
    pushedStandby ? ['RepositoryUri'] : ['RepositoryUri', 'ReplicaRepositoryUri'],
  );
  const standbyRepository = pushedStandby && stackOutputs(aws, pushedStandby, ['RepositoryUri']);
  const storage = stackOutputs(aws, target.storage, ['DeployBucketName']);
  const service = stackOutputs(aws, target.primary, [
    'ClusterName',
    'ServiceName',
    'TaskFamily',
    'ContainerName',
    'AlbArn',
    'TargetGroupArn',
    'TaskSecurityGroupId',
    'PublicSubnetIds',
  ]);
  const repositoryName = repository.RepositoryUri.split('/').slice(1).join('/');
  const database = target.database && stackOutputs(aws, target.database, ['DatabaseArn']);
  return {
    repositoryUri: repository.RepositoryUri,
    replicaRepositoryUri: standbyRepository
      ? standbyRepository.RepositoryUri
      : repository.ReplicaRepositoryUri,
    pushedStandby: Boolean(standbyRepository),
    repositoryName,
    deployBucket: storage.DeployBucketName,
    primary: {
      region: target.primary.region,
      cluster: service.ClusterName,
      service: service.ServiceName,
      family: service.TaskFamily,
      container: service.ContainerName,
      albArn: service.AlbArn,
      targetGroupArn: service.TargetGroupArn,
      network: {
        awsvpcConfiguration: {
          subnets: service.PublicSubnetIds.split(','),
          securityGroups: [service.TaskSecurityGroupId],
          assignPublicIp: 'ENABLED',
        },
      },
    },
    standby: target.standby && { region: target.standby.region },
    database: database && {
      region: target.database.region,
      instance: database.DatabaseArn.split(':').at(-1),
    },
  };
}

/** Pre-migration snapshot: Only used as a material for manual recovery in case of accidents. Data is not automatically recovered in case of release failure. */
export function snapshotDatabase(aws, { region, instance }, releaseId) {
  const snapshot = `${instance}-release-${releaseId}`;
  if (
    !/^[A-Za-z][A-Za-z0-9-]{0,254}$/u.test(snapshot) ||
    snapshot.includes('--') ||
    snapshot.endsWith('-')
  ) {
    throw new Error(`快照标识不合法：${snapshot}`);
  }
  aws(
    [
      'rds',
      'create-db-snapshot',
      '--db-instance-identifier',
      instance,
      '--db-snapshot-identifier',
      snapshot,
      '--tags',
      'Key=df:release,Value=' + releaseId,
    ],
    { region },
  );
  aws(['rds', 'wait', 'db-snapshot-available', '--db-snapshot-identifier', snapshot], {
    region,
    json: false,
  });
  return snapshot;
}

/** Migration pre-snapshot and automatic backup for the same retention period: Create a release snapshot that covers the entire retention period and delete it. */
export const RELEASE_SNAPSHOT_RETENTION_DAYS = 30;

/** Only manual snapshots from this repository, with `df:release` tags and named according to the release; other manual snapshots (drills, manual operations) are not allowed. */
export function pruneReleaseSnapshots(aws, { region, instance }, now = new Date()) {
  const cutoff = now.getTime() - RELEASE_SNAPSHOT_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const { DBSnapshots: snapshots = [] } = aws(
    [
      'rds',
      'describe-db-snapshots',
      '--db-instance-identifier',
      instance,
      '--snapshot-type',
      'manual',
    ],
    { region },
  );
  const expired = snapshots.filter(
    (item) =>
      item.DBSnapshotIdentifier?.startsWith(`${instance}-release-`) &&
      (item.TagList ?? []).some((tag) => tag.Key === 'df:release') &&
      Date.parse(item.SnapshotCreateTime) < cutoff,
  );
  for (const item of expired)
    aws(['rds', 'delete-db-snapshot', '--db-snapshot-identifier', item.DBSnapshotIdentifier], {
      region,
    });
  return expired.map((item) => item.DBSnapshotIdentifier);
}

/** The key names in SOPS dotenv are in plaintext: It is possible to determine which keys are present in the ciphertext without decryption. Those starting with `sops_` are metadata. */
export function ciphertextKeys(text) {
  return text
    .split('\n')
    .map((line) => /^([A-Za-z_][A-Za-z0-9_]*)=/u.exec(line)?.[1])
    .filter((key) => key && !key.startsWith('sops_'));
}

/** The injection points at the run-time and the ciphertext must not have the same name (the deployment configuration「Run-time Injection」): The SOP injection will overwrite the value defined in the task. */
export function assertRuntimeEnvDisjoint(
  registration,
  releaseRoot,
  read = (file) => readFileSync(file, 'utf8'),
) {
  const aggregate = Object.keys(registration.apps).length > 1;
  for (const [name, app] of Object.entries(registration.apps)) {
    if (!app.environment) continue;
    const runtime = [...(app.runtimeEnv ?? []), ...Object.values(app.runtimeEnvAliases ?? {})];
    const declared = (app.requiredEnv ?? []).filter((key) => runtime.includes(key));
    const config = path.join(
      releaseRoot,
      aggregate ? `config/${name}/prod.private.env` : 'config/prod.private.env',
    );
    const encrypted = ciphertextKeys(read(config)).filter((key) => runtime.includes(key));
    const overlap = [...new Set([...declared, ...encrypted])].sort();
    if (overlap.length)
      throw new Error(`运行面注入键同时出现在密文或必需键中：${name} ${overlap.join(', ')}`);
  }
}

/** Pre-check task: Decrypt the ciphertext under the task role in this area, and confirm that the required keys and runtime injection keys are in place. */
export function preflightCommand(registration, releaseRoot) {
  const aggregate = Object.keys(registration.apps).length > 1;
  const steps = Object.entries(registration.apps)
    .filter(([, app]) => app.environment)
    .map(([name, app]) => {
      const config = `${releaseRoot}/${aggregate ? `config/${name}/prod.private.env` : 'config/prod.private.env'}`;
      const keys = [...(app.requiredEnv ?? []), ...(app.runtimeEnv ?? [])];
      const checks =
        keys
          .flatMap((key) => {
            const alias = app.runtimeEnvAliases?.[key];
            const missing = `{ echo "缺少生产变量：${key}" >&2; exit 1; }`;
            if (!alias) return [`test -n "\${${key}:-}" || ${missing}`];
            return [
              `test -n "\${${key}:-\${${alias}:-}}" || ${missing}`,
              `if [ "\${${key}+x}" = x ] && [ "\${${alias}+x}" = x ] && [ "\${${key}}" != "\${${alias}}" ]; then echo "生产变量冲突：${key} / ${alias}" >&2; exit 1; fi`,
            ];
          })
          .join('; ') || ':';
      return `sops exec-env ${shellQuote(config)} ${shellQuote(`bash -c ${shellQuote(checks)}`)}`;
    });
  return ['bash', '-c', `set -euo pipefail\n${steps.join('\n') || ':'}`];
}

function imagePushTarget(registration, resolved, prepared) {
  return {
    region: resolved.primary.region,
    repositoryUri: resolved.repositoryUri,
    dockerfile: registration.target.dockerfile,
    packagePath: prepared.packagePath,
    releaseId: prepared.manifest.releaseId,
    gitRef: prepared.manifest.gitRef,
    deploymentFingerprint: registration.deploymentFingerprint,
    mirrors: resolved.pushedStandby
      ? [{ region: resolved.standby.region, repositoryUri: resolved.replicaRepositoryUri }]
      : [],
  };
}

/**
 * Preparation: Only build and push the two-zone image, without locking, and without affecting the services and database.
 * Return the mirrored part of the candidate credential; the credential storage and binding to HEAD are handled by release.mjs.
 */
export function stageEcs(
  registration,
  prepared,
  { aws = createAwsRunner(), spawn = spawnSync } = {},
) {
  assertRuntimeEnvDisjoint(registration, prepared.releaseRoot);
  const resolved = resolveEcsTarget(aws, registration);
  const built = buildAndPushImage(aws, imagePushTarget(registration, resolved, prepared), {
    spawn,
  });
  const staged = {
    releaseId: prepared.manifest.releaseId,
    ref: prepared.manifest.gitRef,
    digest: built.digest,
    ...(registration.deploymentFingerprint
      ? { deploymentFingerprint: registration.deploymentFingerprint }
      : {}),
  };
  // Push means the same manifest: immediately verify each repository with the credentials, and write the credentials only after obtaining the same summary in both regions.
  stagedImage(aws, resolved, staged);
  return staged;
}

/** Check candidate credentials before switching: The summaries retrieved by each repository based on the release ID tag (non-overlapping) must match the credential summary. */
export function stagedImage(aws, resolved, staged) {
  const repositories = [{ region: resolved.primary.region, uri: resolved.repositoryUri }];
  if (resolved.pushedStandby)
    repositories.push({ region: resolved.standby.region, uri: resolved.replicaRepositoryUri });
  for (const { region, uri } of repositories) {
    const name = uri.split('/').slice(1).join('/');
    let found = null;
    try {
      const image = aws(
        [
          'ecr',
          'describe-images',
          '--repository-name',
          name,
          '--image-ids',
          `imageTag=${staged.releaseId}`,
        ],
        { region },
      )?.imageDetails?.[0];
      if (
        !staged.deploymentFingerprint ||
        image?.imageTags?.includes(`deployment-${staged.deploymentFingerprint}-${staged.releaseId}`)
      ) {
        found = image?.imageDigest ?? null;
      }
    } catch {
      found = null;
    }
    if (found !== staged.digest)
      throw new Error(`候选镜像与凭证不一致：${region}/${name}:${staged.releaseId}，须重新预备`);
  }
  return { digest: staged.digest, image: `${resolved.repositoryUri}@${staged.digest}` };
}

/**
 * Container release transaction (the release procedure「Container Release Transaction」).
 *
 * Release with zero interruptions: no maintenance, no scaling down, no downtime. The migration only includes backward-compatible extensions; old tasks will continue to be served as before.
 * Create a database snapshot before migration as a backup. Any failures should only roll back the service to the previous version, with the database remaining unchanged.
 * Whether to restore by snapshot or time point is determined during the incident process.
 */
export async function deployEcs(
  registration,
  prepared,
  {
    aws = createAwsRunner(),
    spawn = spawnSync,
    transaction,
    evidenceRoot,
    replica = {},
    staged = null,
  } = {},
) {
  const target = registration.target;
  const releaseId = prepared.manifest.releaseId;
  const gitRef = prepared.manifest.gitRef;
  const releaseRoot = target.releaseRoot;
  const resolved = resolveEcsTarget(aws, registration);
  const { primary } = resolved;
  const startedAt = new Date().toISOString();
  const record = {
    releaseId,
    ref: gitRef,
    image: null,
    previous: null,
    candidate: null,
    standby: null,
    snapshot: null,
    snapshotPrune: null,
    migrated: false,
  };
  let status = 'failed';
  let detail = null;
  let recovered = false;
  let unlock = null;
  let serviceTouched = false;
  const runTask = (command, taskDefinition = record.candidate) =>
    runOneOff(aws, primary, { taskDefinition, network: primary.network, command });
  const ctx = { aws, resolved, releaseId, releaseRoot: prepared.releaseRoot, record, runTask };
  // Intersection pre-checking for read-only local release, performed before any production side effects.
  assertRuntimeEnvDisjoint(registration, prepared.releaseRoot);
  if (registration.migrate && !resolved.database)
    throw new Error('登记了迁移的容器 registration 必须登记 target.database，迁移前快照不可省略');
  // Switch (after preparation): The credentials must be the same as the current package's release, and the mirror should still be in each repository. Verify before locking.
  if (
    staged &&
    (staged.releaseId !== releaseId ||
      staged.ref !== gitRef ||
      staged.deploymentFingerprint !== registration.deploymentFingerprint)
  )
    throw new Error('候选凭证与本次 package 不一致，须重新预备');
  const stagedBuilt = staged ? stagedImage(aws, resolved, staged) : null;
  try {
    unlock = acquireLock(
      aws,
      { bucket: resolved.deployBucket, key: target.lockKey, region: primary.region },
      {
        ref: gitRef,
        lockId: transaction?.lockId,
        releaseId,
        startedAt,
      },
    );
    const built =
      stagedBuilt ??
      buildAndPushImage(aws, imagePushTarget(registration, resolved, prepared), { spawn });
    record.image = built;
    record.previous = serviceState(aws, primary);
    record.candidate = registerImage(
      aws,
      { region: primary.region, family: primary.family, container: primary.container },
      built.image,
    );
    runTask(preflightCommand(registration, releaseRoot));
    await transaction?.assertPrevious?.(ctx);
    if (registration.migrate) {
      record.snapshot = snapshotDatabase(aws, resolved.database, releaseId);
      // Cleaning up old snapshots failed, only for evidence, not to block release (delivery Step 8).
      try {
        record.snapshotPrune = {
          deleted: pruneReleaseSnapshots(aws, resolved.database),
          error: null,
        };
      } catch (error) {
        record.snapshotPrune = {
          deleted: [],
          error: error instanceof Error ? error.message : String(error),
        };
      }
      record.migrated = true;
      runTask([`${releaseRoot}/bin/migrate`]);
    }
    // Launch pre-check (delivery Step 9): Stop the old version first, then start the new product. Before stopping the old version, ensure that the candidate version can be launched. The service remains unchanged during this process.
    await transaction?.beforeRoll?.(ctx);
    serviceTouched = true;
    rollService(aws, primary, {
      taskDefinition: record.candidate,
      desiredCount: Math.max(record.previous.desiredCount, target.desiredCount ?? 1),
    });
    await transaction?.afterSwitch?.(ctx);
    await transaction?.verify?.(ctx);
    // The backup zone usually has no services: Only confirm that the same digest has been copied to the backup zone repository. When switching regions, a stack is created using the current digest.
    if (resolved.standby) {
      waitForReplica(
        aws,
        { region: resolved.standby.region, repositoryName: resolved.repositoryName },
        built.digest,
        replica,
      );
      record.standby = { region: resolved.standby.region, digest: built.digest };
    }
    await transaction?.commit?.(ctx);
    status = 'succeeded';
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
    if (unlock && (transaction?.canRollback?.() ?? true)) {
      try {
        // Only code: Migration is backward compatible, and old revisions will continue to serve on the new schema; rolling back will also start with the old tasks first and then stop the candidates.
        if (serviceTouched)
          rollService(aws, primary, {
            taskDefinition: record.previous.taskDefinition,
            desiredCount: record.previous.desiredCount,
          });
        await transaction?.afterRecovery?.({ ...ctx, serviceTouched });
        await transaction?.onRecovered?.(ctx);
        recovered = true;
      } catch (recoveryError) {
        detail += `；回滚失败，部署锁与现场已保留：${recoveryError instanceof Error ? recoveryError.message : String(recoveryError)}`;
      }
    }
    throw new Error(detail, { cause: error });
  } finally {
    if (unlock && (status === 'succeeded' || recovered)) {
      try {
        unlock();
      } catch {
        process.stderr.write(`部署锁清理失败：s3://${resolved.deployBucket}/${target.lockKey}\n`);
      }
    }
    if (evidenceRoot) {
      mkdirSync(evidenceRoot, { recursive: true });
      writeFileSync(
        path.join(evidenceRoot, `${releaseId}.json`),
        `${JSON.stringify(
          {
            schemaVersion: 1,
            registration: registration.id,
            product: registration.product,
            runtime: 'ecs',
            region: primary.region,
            service: primary.service,
            ref: gitRef,
            releaseId,
            image: record.image?.digest ?? null,
            staged: Boolean(staged),
            previousTaskDefinition: record.previous?.taskDefinition ?? null,
            candidateTaskDefinition: record.candidate,
            standbyReplica: record.standby,
            migrated: record.migrated,
            snapshot: record.snapshot,
            snapshotPrune: record.snapshotPrune,
            // Failure rollback only affects the code; whether data needs to be restored after migration has been performed depends on the decision made by the person based on the snapshot or time-point recovery.
            dataRecovery:
              status === 'failed' && record.migrated
                ? `manual: ${record.snapshot} 或时间点恢复`
                : null,
            // Evidence for the criteria of product hooks (rollback target, start pre-check, empty receipt, etc.), written into record.product by product transactions.
            product: record.product ?? null,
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
  return record;
}
