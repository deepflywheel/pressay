import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import {
  acquireLock,
  resumeLock,
  nextTaskDefinition,
  rollService,
  runOneOff,
  stackOutputs,
} from '../../scripts/toolchain/scripts/deployment/ecs.mjs';

function fakeAws(handlers) {
  const calls = [];
  const aws = (args, options = {}) => {
    calls.push({ args, options });
    const key = args.slice(0, 2).join(' ');
    const handler = handlers[key];
    if (!handler) throw new Error(`未预期的调用：${key}`);
    return handler(args, options);
  };
  return { aws, calls };
}

test('栈输出缺键或栈回滚时失败，不猜测资源', () => {
  const ok = fakeAws({
    'cloudformation describe-stacks': () => ({
      Stacks: [
        {
          StackStatus: 'UPDATE_COMPLETE',
          Outputs: [{ OutputKey: 'ClusterName', OutputValue: 'fixture-pressay' }],
        },
      ],
    }),
  });
  assert.deepEqual(stackOutputs(ok.aws, { name: 's', region: 'us-west-2' }, ['ClusterName']), {
    ClusterName: 'fixture-pressay',
  });
  assert.throws(
    () => stackOutputs(ok.aws, { name: 's', region: 'us-west-2' }, ['ServiceName']),
    /缺少输出：ServiceName/,
  );
  const rolled = fakeAws({
    'cloudformation describe-stacks': () => ({
      Stacks: [{ StackStatus: 'UPDATE_ROLLBACK_COMPLETE', Outputs: [] }],
    }),
  });
  assert.throws(() => stackOutputs(rolled.aws, { name: 's', region: 'us-west-2' }), /栈不可用/);
});

test('部署锁用条件写入，锁已存在即失败', () => {
  const free = fakeAws({
    's3api put-object': () => ({ ETag: 'v1' }),
    's3api delete-object': () => ({}),
  });
  const release = acquireLock(
    free.aws,
    { bucket: 'b', key: 'locks/pressay', region: 'us-west-2' },
    { ref: 'x', lockId: 'a' },
  );
  assert.ok(free.calls[0].args.includes('--if-none-match'));
  assert.ok(free.calls[0].args.includes('attempt=a,ref=x'));
  release();
  assert.deepEqual(free.calls[1].args.slice(-2), ['--if-match', 'v1']);
  assert.equal(free.calls[1].args[1], 'delete-object');
  const held = fakeAws({
    's3api put-object': () => {
      throw new Error('PreconditionFailed');
    },
  });
  assert.throws(
    () => acquireLock(held.aws, { bucket: 'b', key: 'k', region: 'us-west-2' }, {}),
    /部署锁已被占用/,
  );
});

test('新任务定义只替换镜像并去掉只读字段', () => {
  const current = {
    taskDefinitionArn: 'arn:old',
    revision: 7,
    status: 'ACTIVE',
    family: 'fixture-pressay-server',
    containerDefinitions: [
      {
        name: 'server',
        image: 'old',
        environment: [{ name: 'HOST', value: '0.0.0.0' }],
        stopTimeout: 12,
      },
    ],
  };
  const next = nextTaskDefinition(current, { container: 'server', image: 'repo@sha256:new' });
  assert.equal(next.taskDefinitionArn, undefined);
  assert.equal(next.revision, undefined);
  assert.equal(next.containerDefinitions[0].image, 'repo@sha256:new');
  assert.deepEqual(next.containerDefinitions[0].environment, [{ name: 'HOST', value: '0.0.0.0' }]);
  assert.equal(next.containerDefinitions[0].stopTimeout, 12);
  assert.equal(current.containerDefinitions[0].image, 'old');
  assert.throws(
    () => nextTaskDefinition(current, { container: 'missing', image: 'x' }),
    /缺少容器/,
  );
});

test('同一旧镜像的容器一起替换，引用其他镜像的容器保持不变', () => {
  const current = {
    family: 'fixture-other',
    containerDefinitions: [
      { name: 'ingress', image: 'repo@sha256:old' },
      { name: 'server', image: 'repo@sha256:old' },
      { name: 'web', image: 'repo@sha256:old' },
      { name: 'sidecar', image: 'other@sha256:keep' },
    ],
  };
  const next = nextTaskDefinition(current, { container: 'server', image: 'repo@sha256:new' });
  assert.deepEqual(
    next.containerDefinitions.map((c) => c.image),
    ['repo@sha256:new', 'repo@sha256:new', 'repo@sha256:new', 'other@sha256:keep'],
  );
});

test('一次性任务退出码非 0 即失败', () => {
  const failing = fakeAws({
    'ecs run-task': () => ({ tasks: [{ taskArn: 'arn:task' }] }),
    'ecs wait': () => '',
    'ecs describe-tasks': () => ({
      tasks: [
        {
          containers: [{ name: 'server', exitCode: 1 }],
          stoppedReason: 'Essential container exited',
        },
      ],
    }),
  });
  assert.throws(
    () =>
      runOneOff(
        failing.aws,
        { region: 'us-west-2', cluster: 'c', container: 'server' },
        { taskDefinition: 'td', network: {}, command: ['bin/migrate'] },
      ),
    /一次性任务失败（bin\/migrate）：exit=1/,
  );
  const passing = fakeAws({
    'ecs run-task': () => ({ tasks: [{ taskArn: 'arn:task' }] }),
    'ecs wait': () => '',
    'ecs describe-tasks': () => ({ tasks: [{ containers: [{ name: 'server', exitCode: 0 }] }] }),
  });
  assert.equal(
    runOneOff(
      passing.aws,
      { region: 'us-west-2', cluster: 'c', container: 'server' },
      { taskDefinition: 'td', network: {}, command: ['bin/migrate'] },
    ),
    'arn:task',
  );
  const overrides = JSON.parse(
    passing.calls[0].args[passing.calls[0].args.indexOf('--overrides') + 1],
  );
  assert.deepEqual(overrides.containerOverrides[0].command, ['bin/migrate']);
});

test('服务滚动后必须稳定在目标修订', () => {
  const drifted = fakeAws({
    'ecs update-service': () => ({}),
    'ecs wait': () => '',
    'ecs describe-services': () => ({
      services: [{ status: 'ACTIVE', taskDefinition: 'arn:previous', desiredCount: 1 }],
    }),
  });
  assert.throws(
    () =>
      rollService(
        drifted.aws,
        { region: 'us-west-2', cluster: 'c', service: 's' },
        { taskDefinition: 'arn:next' },
      ),
    /服务未稳定在目标修订/,
  );
});

// ---- deployEcs: Performs the entire container deployment process using the injected AWS and Docker executor. ----
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  assertRuntimeEnvDisjoint,
  ciphertextKeys,
  deployEcs,
  gitTag,
  preflightCommand,
  RELEASE_SNAPSHOT_RETENTION_DAYS,
  runtimeRelease,
  stageEcs,
} from '../../scripts/toolchain/scripts/deployment/ecs.mjs';

const releaseId = '20261029-120000-0123456789ab';
const gitRef = '0123456789ab'.padEnd(40, 'c');
const digest = `sha256:${'d'.repeat(64)}`;
const registration = {
  id: 'fixture',
  product: 'fixture',
  apps: {
    server: { environment: 'fixture.env', requiredEnv: ['DATABASE_URL'], runtimeEnv: ['HOST'] },
    admin: {},
  },
  migrate: { app: 'server', command: 'exec node migrate.js apply' },
  target: {
    kind: 'ecs',
    dockerfile: '/fixture/Dockerfile',
    releaseRoot: '/srv/release',
    lockKey: 'locks/fixture.json',
    desiredCount: 1,
    repository: { region: 'us-west-2', stack: 'ecr' },
    storage: { region: 'us-west-2', stack: 'storage' },
    primary: { region: 'us-west-2', stack: 'service' },
    database: { region: 'us-west-2', stack: 'database' },
    standby: { region: 'us-east-1' },
  },
};
const outputs = {
  ecr: {
    RepositoryUri: '1.dkr.ecr.us-west-2.amazonaws.com/fixture',
    ReplicaRepositoryUri: '1.dkr.ecr.us-east-1.amazonaws.com/fixture',
  },
  storage: { DeployBucketName: 'deploy-bucket' },
  database: { DatabaseArn: 'arn:aws:rds:us-west-2:1:db:df-db' },
  service: {
    ClusterName: 'c',
    ServiceName: 's',
    TaskFamily: 'f',
    ContainerName: 'server',
    AlbArn: 'arn:alb',
    TargetGroupArn: 'arn:tg',
    TaskSecurityGroupId: 'sg-1',
    PublicSubnetIds: 'subnet-a,subnet-b',
  },
};

function fixture({
  ciphertext = 'DATABASE_URL=ENC[x]\nsops_version=3.13.3\n',
  lockHeld = false,
  failCommand = null,
  existingSnapshots = [],
  pruneError = null,
} = {}) {
  const dir = mkdtempSync(path.join(tmpdir(), 'df-ecs-deploy-'));
  const releaseRoot = path.join(dir, 'release');
  mkdirSync(path.join(releaseRoot, 'config/server'), { recursive: true });
  writeFileSync(path.join(releaseRoot, 'config/server/prod.private.env'), ciphertext);
  const packagePath = path.join(dir, 'package', `fixture-${releaseId}.tgz`);
  mkdirSync(path.dirname(packagePath), { recursive: true });
  writeFileSync(packagePath, '');
  const state = {
    taskDefinition: 'arn:td:1',
    desiredCount: 1,
    revisions: 1,
    locked: lockHeld,
    snapshots: [],
    deleted: [],
  };
  const events = [];
  const aws = (args, { region } = {}) => {
    const key = args.slice(0, 2).join(' ');
    events.push({ key, region, args });
    switch (key) {
      case 'cloudformation describe-stacks':
        return {
          Stacks: [
            {
              StackStatus: 'CREATE_COMPLETE',
              Outputs: Object.entries(outputs[args[3]]).map(([OutputKey, OutputValue]) => ({
                OutputKey,
                OutputValue,
              })),
            },
          ],
        };
      case 's3api put-object':
        if (state.locked) throw new Error('PreconditionFailed');
        state.locked = true;
        return { ETag: 'v1' };
      case 's3api delete-object':
        state.locked = false;
        return {};
      case 'ecr get-login-password':
        return 'token';
      case 'ecr describe-images':
        return {
          imageDetails: [
            { imageDigest: digest, imageTags: [releaseId, gitTag(gitRef, releaseId)] },
          ],
        };
      case 'ecs describe-services':
        return {
          services: [
            {
              status: 'ACTIVE',
              taskDefinition: state.taskDefinition,
              desiredCount: state.desiredCount,
              networkConfiguration: {},
            },
          ],
        };
      case 'ecs describe-task-definition':
        return {
          taskDefinition: {
            family: 'f',
            containerDefinitions: [{ name: 'server', image: `x@${digest}` }],
          },
        };
      case 'ecs register-task-definition':
        state.revisions += 1;
        return { taskDefinition: { taskDefinitionArn: `arn:td:${state.revisions}` } };
      case 'ecs run-task': {
        const command = JSON.parse(args[args.indexOf('--overrides') + 1]).containerOverrides[0]
          .command;
        state.lastCommand = command;
        return { tasks: [{ taskArn: `arn:task:${events.length}` }] };
      }
      case 'ecs wait':
        return '';
      case 'ecs describe-tasks': {
        const failed = failCommand && state.lastCommand.join(' ').includes(failCommand);
        return { tasks: [{ containers: [{ name: 'server', exitCode: failed ? 1 : 0 }] }] };
      }
      case 'rds create-db-snapshot':
        state.snapshots.push(args[args.indexOf('--db-snapshot-identifier') + 1]);
        return {};
      case 'rds wait':
        return '';
      case 'rds describe-db-snapshots':
        if (pruneError) throw new Error(pruneError);
        return { DBSnapshots: existingSnapshots };
      case 'rds delete-db-snapshot':
        state.deleted.push(args[args.indexOf('--db-snapshot-identifier') + 1]);
        return {};
      case 'ecs update-service':
        state.taskDefinition = args[args.indexOf('--task-definition') + 1];
        if (args.includes('--desired-count'))
          state.desiredCount = Number(args[args.indexOf('--desired-count') + 1]);
        return {};
      default:
        throw new Error(`未预期的调用：${key}`);
    }
  };
  const builds = [];
  const spawn = (command, args) => {
    builds.push(args);
    return { status: 0 };
  };
  const prepared = { manifest: { releaseId, gitRef }, packagePath, releaseRoot };
  const cleanup = () => rmSync(dir, { recursive: true, force: true });
  return { aws, spawn, prepared, events, builds, state, dir, cleanup };
}

const hooks = (log, overrides = {}) => ({
  assertPrevious: async () => log.push('assertPrevious'),
  afterSwitch: async () => log.push('afterSwitch'),
  afterRecovery: async () => log.push('afterRecovery'),
  onRecovered: async () => log.push('onRecovered'),
  verify: async () => log.push('verify'),
  commit: async () => log.push('commit'),
  ...overrides,
});
const commands = (events) =>
  events
    .filter((e) => e.key === 'ecs run-task')
    .map((e) =>
      JSON.parse(e.args[e.args.indexOf('--overrides') + 1]).containerOverrides[0].command.join(' '),
    );
const scales = (events) =>
  events
    .filter((e) => e.key === 'ecs update-service')
    .map(
      (e) =>
        `${e.args[e.args.indexOf('--task-definition') + 1]}=${e.args[e.args.indexOf('--desired-count') + 1]}`,
    );
const evidence = (dir) =>
  JSON.parse(
    readFileSync(path.join(dir, 'evidence', readdirSync(path.join(dir, 'evidence'))[0]), 'utf8'),
  );
const snapshotId = `df-db-release-${releaseId}`;

test('容器发布成功：加锁 → 镜像 → 预检 → 迁移前快照 → 迁移 → 滚动 → 验证 → 备区复制 → 收尾解锁，全程不缩容', async () => {
  const deployment = fixture();
  const log = [];
  try {
    const record = await deployEcs(registration, deployment.prepared, {
      aws: deployment.aws,
      spawn: deployment.spawn,
      transaction: hooks(log),
      evidenceRoot: path.join(deployment.dir, 'evidence'),
      replica: { attempts: 1, sleepMs: 0 },
    });
    assert.deepEqual(log, ['assertPrevious', 'afterSwitch', 'verify', 'commit']);
    assert.equal(commands(deployment.events)[0].startsWith('bash -c set -euo pipefail'), true);
    assert.deepEqual(commands(deployment.events).slice(1), ['/srv/release/bin/migrate']);
    // Snapshots precede migration; services only scroll once to the candidate state, never shrink to 0.
    const order = deployment.events.map((e) => e.key);
    assert.ok(order.indexOf('rds create-db-snapshot') < order.lastIndexOf('ecs run-task'));
    assert.deepEqual(deployment.state.snapshots, [snapshotId]);
    assert.deepEqual(scales(deployment.events), ['arn:td:2=1']);
    const build = deployment.builds.find((args) => args[0] === 'buildx');
    assert.ok(build.includes(`RELEASE_PACKAGE=fixture-${releaseId}.tgz`));
    assert.ok(
      build.includes(`1.dkr.ecr.us-west-2.amazonaws.com/fixture:${gitTag(gitRef, releaseId)}`),
    );
    assert.equal(build.at(-1), path.dirname(deployment.prepared.packagePath));
    // The backup area only confirms the replication has arrived, without registering revisions or establishing services.
    assert.ok(
      deployment.events.some((e) => e.key === 'ecr describe-images' && e.region === 'us-east-1'),
    );
    assert.ok(!deployment.events.some((e) => e.region === 'us-east-1' && e.key.startsWith('ecs ')));
    assert.deepEqual(record.standby, { region: 'us-east-1', digest });
    assert.equal(deployment.state.locked, false);
    assert.equal(evidence(deployment.dir).status, 'succeeded');
    assert.equal(evidence(deployment.dir).candidateTaskDefinition, 'arn:td:2');
    assert.equal(evidence(deployment.dir).snapshot, snapshotId);
    assert.equal(evidence(deployment.dir).dataRecovery, null);
  } finally {
    deployment.cleanup();
  }
});

test('迁移失败：服务未动，不恢复数据，证据指向快照供人工判断；锁照常释放', async () => {
  const deployment = fixture({ failCommand: '/srv/release/bin/migrate' });
  const log = [];
  try {
    await assert.rejects(
      deployEcs(registration, deployment.prepared, {
        aws: deployment.aws,
        spawn: deployment.spawn,
        transaction: hooks(log),
        evidenceRoot: path.join(deployment.dir, 'evidence'),
      }),
      /一次性任务失败/,
    );
    assert.deepEqual(log, ['assertPrevious', 'afterRecovery', 'onRecovered']);
    assert.deepEqual(scales(deployment.events), []);
    assert.equal(deployment.state.taskDefinition, 'arn:td:1');
    assert.equal(deployment.state.locked, false);
    assert.equal(evidence(deployment.dir).recovered, true);
    assert.equal(evidence(deployment.dir).migrated, true);
    assert.equal(evidence(deployment.dir).dataRecovery, `manual: ${snapshotId} 或时间点恢复`);
  } finally {
    deployment.cleanup();
  }
});

test('迁移后验证失败：只把服务滚回旧修订与原任务数，不缩容、不碰数据库', async () => {
  const deployment = fixture();
  const log = [];
  try {
    const transaction = hooks(log, {
      verify: async () => {
        throw new Error('生产探针失败');
      },
    });
    await assert.rejects(
      deployEcs(registration, deployment.prepared, {
        aws: deployment.aws,
        spawn: deployment.spawn,
        transaction,
        evidenceRoot: path.join(deployment.dir, 'evidence'),
      }),
      /生产探针失败/,
    );
    assert.deepEqual(scales(deployment.events), ['arn:td:2=1', 'arn:td:1=1']);
    // Rollback without touching the database: No RDS calls are made, except for cleaning up the pre-migration snapshot and the old release snapshot.
    const snapshotKeys = [
      'rds create-db-snapshot',
      'rds wait',
      'rds describe-db-snapshots',
      'rds delete-db-snapshot',
    ];
    assert.ok(
      !deployment.events.some((e) => e.key.startsWith('rds ') && !snapshotKeys.includes(e.key)),
    );
    assert.equal(deployment.state.locked, false);
    assert.equal(evidence(deployment.dir).recovered, true);
  } finally {
    deployment.cleanup();
  }
});

test('迁移前失败：不打快照、不迁移、服务未动，锁照常释放', async () => {
  const deployment = fixture({ failCommand: 'set -euo pipefail' });
  const log = [];
  try {
    await assert.rejects(
      deployEcs(registration, deployment.prepared, {
        aws: deployment.aws,
        spawn: deployment.spawn,
        transaction: hooks(log),
        evidenceRoot: path.join(deployment.dir, 'evidence'),
      }),
      /一次性任务失败/,
    );
    assert.deepEqual(deployment.state.snapshots, []);
    assert.deepEqual(scales(deployment.events), []);
    assert.equal(deployment.state.locked, false);
    assert.equal(evidence(deployment.dir).migrated, false);
    assert.equal(evidence(deployment.dir).dataRecovery, null);
  } finally {
    deployment.cleanup();
  }
});

test('登记了迁移却没登记数据库：在加锁与任何生产调用之前失败', async () => {
  const deployment = fixture();
  try {
    const { database, ...withoutDatabase } = registration.target;
    void database;
    await assert.rejects(
      deployEcs({ ...registration, target: withoutDatabase }, deployment.prepared, {
        aws: deployment.aws,
        spawn: deployment.spawn,
        transaction: hooks([]),
      }),
      /必须登记 target.database/,
    );
    assert.ok(!deployment.events.some((e) => e.key === 's3api put-object'));
  } finally {
    deployment.cleanup();
  }
});

test('回滚本身失败：保留部署锁与现场', async () => {
  const deployment = fixture();
  try {
    const transaction = hooks([], {
      verify: async () => {
        throw new Error('生产探针失败');
      },
      afterRecovery: async () => {
        throw new Error('官网指针翻回失败');
      },
    });
    await assert.rejects(
      deployEcs(registration, deployment.prepared, {
        aws: deployment.aws,
        spawn: deployment.spawn,
        transaction,
        evidenceRoot: path.join(deployment.dir, 'evidence'),
      }),
      /回滚失败，部署锁与现场已保留/,
    );
    assert.equal(deployment.state.locked, true);
    assert.equal(evidence(deployment.dir).recovered, false);
  } finally {
    deployment.cleanup();
  }
});

test('部署锁被占用：不构建镜像、不动服务，也不删别人的锁', async () => {
  const deployment = fixture({ lockHeld: true });
  try {
    await assert.rejects(
      deployEcs(registration, deployment.prepared, {
        aws: deployment.aws,
        spawn: deployment.spawn,
        transaction: hooks([]),
        evidenceRoot: path.join(deployment.dir, 'evidence'),
      }),
      /部署锁已被占用/,
    );
    assert.equal(deployment.builds.length, 0);
    assert.ok(!deployment.events.some((e) => e.key === 's3api delete-object'));
    assert.equal(deployment.state.locked, true);
  } finally {
    deployment.cleanup();
  }
});

test('运行面注入键出现在密文里：在加锁与任何生产调用之前失败', async () => {
  const deployment = fixture({ ciphertext: 'DATABASE_URL=ENC[x]\nHOST=ENC[y]\nsops_mac=ENC[z]\n' });
  try {
    await assert.rejects(
      deployEcs(registration, deployment.prepared, {
        aws: deployment.aws,
        spawn: deployment.spawn,
        transaction: hooks([]),
        evidenceRoot: path.join(deployment.dir, 'evidence'),
      }),
      /运行面注入键同时出现在密文或必需键中：server HOST/,
    );
    assert.ok(
      !deployment.events.some((e) => e.key.startsWith('s3api') || e.key.startsWith('ecs ')),
    );
  } finally {
    deployment.cleanup();
  }
  assert.deepEqual(ciphertextKeys('A=ENC[1]\nsops_version=3\n#x\nB=ENC[2]'), ['A', 'B']);
  assert.throws(
    () =>
      assertRuntimeEnvDisjoint(
        { apps: { server: { environment: 'e', requiredEnv: ['HOST'], runtimeEnv: ['HOST'] } } },
        '/r',
        () => '',
      ),
    /HOST/,
  );
});

test('预检任务经 sops 解密并检查必需键与运行面注入键；现网修订按 digest 反查 release 与 Git ref', () => {
  const [shell, flag, script] = preflightCommand(registration, '/srv/release');
  assert.deepEqual([shell, flag], ['bash', '-c']);
  assert.match(script, /sops exec-env '\/srv\/release\/config\/server\/prod\.private\.env'/);
  assert.match(script, /DATABASE_URL/);
  assert.match(script, /HOST/);
  const deployment = fixture();
  try {
    assert.deepEqual(
      runtimeRelease(
        deployment.aws,
        { region: 'us-west-2', repositoryName: 'fixture' },
        'arn:td:1',
        'server',
      ),
      { releaseId, gitRef, digest, taskDefinition: 'arn:td:1' },
    );
  } finally {
    deployment.cleanup();
  }
});

test(
  'ECS preflight accepts the legacy runtime name and rejects conflicting names',
  {
    skip: process.platform === 'win32',
  },
  () => {
    const config = {
      apps: {
        server: {
          environment: 'fixture.env',
          runtimeEnv: ['PRESSAY_LLM_REGION'],
          runtimeEnvAliases: { PRESSAY_LLM_REGION: 'DF_LLM_REGION' },
        },
      },
    };
    assert.throws(
      () => assertRuntimeEnvDisjoint(config, '/r', () => 'DF_LLM_REGION=ENC[fixture]\n'),
      /DF_LLM_REGION/,
    );
    const [shell, flag, script] = preflightCommand(config, '/r');
    const check = (settings) =>
      spawnSync(shell, [flag, `sops() { eval "$3"; }; ${script}`], {
        env: { PATH: process.env.PATH, ...settings },
        encoding: 'utf8',
      });
    assert.equal(check({ DF_LLM_REGION: 'us-west-2' }).status, 0);
    assert.equal(check({ PRESSAY_LLM_REGION: 'us-west-2' }).status, 0);
    assert.match(check({}).stderr, /PRESSAY_LLM_REGION/);
    const conflicting = check({
      PRESSAY_LLM_REGION: 'us-west-2',
      DF_LLM_REGION: 'us-east-1',
    });
    assert.notEqual(conflicting.status, 0);
    assert.match(conflicting.stderr, /PRESSAY_LLM_REGION \/ DF_LLM_REGION/);
  },
);

test('同一提交重建得到不同的 Git 镜像标签，且都能反查出完整提交', () => {
  const ref = 'a'.repeat(40);
  const first = gitTag(ref, `20261030-010815-${ref.slice(0, 12)}`);
  const second = gitTag(ref, `20261030-011053-${ref.slice(0, 12)}`);
  assert.notEqual(first, second);
  for (const tag of [first, second])
    assert.equal(/^git-([a-f0-9]{40})-[0-9]{8}-[0-9]{6}$/u.exec(tag)?.[1], ref);
  assert.throws(() => gitTag(ref.slice(0, 12), `20261030-010815-${ref.slice(0, 12)}`), /无法生成/u);
});

const releaseSnapshot = (id, daysAgo, tagged = true) => ({
  DBSnapshotIdentifier: id,
  SnapshotCreateTime: new Date(Date.now() - daysAgo * 24 * 60 * 60 * 1000).toISOString(),
  TagList: tagged ? [{ Key: 'df:release', Value: id }] : [],
});

test('迁移前快照与自动备份同一保留期：只删本库满 30 天的发布快照，演练、人工与未满期快照不碰', async () => {
  const deployment = fixture({
    existingSnapshots: [
      releaseSnapshot('df-db-release-old', 31),
      releaseSnapshot('df-db-release-recent', 29),
      releaseSnapshot('df-db-drill-old', 40),
      releaseSnapshot('df-db-release-untagged', 40, false),
      releaseSnapshot('df-other-release-old', 40),
    ],
  });
  try {
    await deployEcs(registration, deployment.prepared, {
      aws: deployment.aws,
      spawn: deployment.spawn,
      transaction: hooks([]),
      evidenceRoot: path.join(deployment.dir, 'evidence'),
      replica: { attempts: 1, sleepMs: 0 },
    });
    assert.equal(RELEASE_SNAPSHOT_RETENTION_DAYS, 30);
    assert.deepEqual(deployment.state.deleted, ['df-db-release-old']);
    // Take this snapshot first, then clean up the old data, ensuring that there is at least a recovery point from before the migration at any time.
    const order = deployment.events.map((e) => e.key);
    assert.ok(order.indexOf('rds create-db-snapshot') < order.indexOf('rds describe-db-snapshots'));
    assert.deepEqual(evidence(deployment.dir).snapshotPrune, {
      deleted: ['df-db-release-old'],
      error: null,
    });
  } finally {
    deployment.cleanup();
  }
});

test('清理旧发布快照失败只记入证据，不阻断发布', async () => {
  const deployment = fixture({ pruneError: 'AccessDenied' });
  try {
    await deployEcs(registration, deployment.prepared, {
      aws: deployment.aws,
      spawn: deployment.spawn,
      transaction: hooks([]),
      evidenceRoot: path.join(deployment.dir, 'evidence'),
      replica: { attempts: 1, sleepMs: 0 },
    });
    assert.equal(evidence(deployment.dir).status, 'succeeded');
    assert.deepEqual(evidence(deployment.dir).snapshotPrune, {
      deleted: [],
      error: 'AccessDenied',
    });
  } finally {
    deployment.cleanup();
  }
});

test('登记了备区仓库栈：同一次构建推两区并登录两区，备区仍核对同一摘要，不要求复制输出', async () => {
  outputs['ecr-east'] = { RepositoryUri: '1.dkr.ecr.us-east-1.amazonaws.com/fixture' };
  outputs['ecr-pushed'] = { RepositoryUri: '1.dkr.ecr.us-west-2.amazonaws.com/fixture' };
  const pushed = {
    ...registration,
    target: {
      ...registration.target,
      repository: { region: 'us-west-2', stack: 'ecr-pushed' },
      standby: { region: 'us-east-1', repository: { region: 'us-east-1', stack: 'ecr-east' } },
    },
  };
  const deployment = fixture();
  try {
    const record = await deployEcs(pushed, deployment.prepared, {
      aws: deployment.aws,
      spawn: deployment.spawn,
      transaction: hooks([]),
      evidenceRoot: path.join(deployment.dir, 'evidence'),
      replica: { attempts: 1, sleepMs: 0 },
    });
    const logins = deployment.events
      .filter((e) => e.key === 'ecr get-login-password')
      .map((e) => e.region);
    assert.deepEqual(logins, ['us-west-2', 'us-east-1']);
    const build = deployment.builds.find((args) => args[0] === 'buildx');
    assert.ok(build.includes(`1.dkr.ecr.us-west-2.amazonaws.com/fixture:${releaseId}`));
    assert.ok(build.includes(`1.dkr.ecr.us-east-1.amazonaws.com/fixture:${releaseId}`));
    assert.ok(
      build.includes(`1.dkr.ecr.us-east-1.amazonaws.com/fixture:${gitTag(gitRef, releaseId)}`),
    );
    assert.deepEqual(record.standby, { region: 'us-east-1', digest });
  } finally {
    deployment.cleanup();
    delete outputs['ecr-east'];
    delete outputs['ecr-pushed'];
  }
});

test('启动预检在迁移之后、滚动之前；预检失败按发布失败处理，服务未动、锁照常释放', async () => {
  const deployment = fixture();
  const log = [];
  try {
    await deployEcs(registration, deployment.prepared, {
      aws: deployment.aws,
      spawn: deployment.spawn,
      transaction: hooks(log, { beforeRoll: async () => log.push('beforeRoll') }),
      evidenceRoot: path.join(deployment.dir, 'evidence'),
      replica: { attempts: 1, sleepMs: 0 },
    });
    const order = deployment.events.map((e) => e.key);
    assert.deepEqual(log, ['assertPrevious', 'beforeRoll', 'afterSwitch', 'verify', 'commit']);
    assert.ok(order.lastIndexOf('ecs run-task') < order.indexOf('ecs update-service'));
  } finally {
    deployment.cleanup();
  }
  const g = fixture();
  try {
    await assert.rejects(
      deployEcs(registration, g.prepared, {
        aws: g.aws,
        spawn: g.spawn,
        transaction: hooks([], {
          beforeRoll: async () => {
            throw new Error('候选 Server 启动中退出');
          },
        }),
        evidenceRoot: path.join(g.dir, 'evidence'),
        replica: { attempts: 1, sleepMs: 0 },
      }),
      /启动中退出/,
    );
    assert.deepEqual(scales(g.events), []);
    assert.equal(g.state.locked, false);
    assert.equal(evidence(g.dir).status, 'failed');
  } finally {
    g.cleanup();
  }
});

test('预备只构建并推送镜像：不加锁、不注册修订、不跑任务、不动服务与数据库', () => {
  const deployment = fixture();
  try {
    const staged = stageEcs(registration, deployment.prepared, {
      aws: deployment.aws,
      spawn: deployment.spawn,
    });
    assert.deepEqual(staged, { releaseId, ref: gitRef, digest });
    assert.equal(deployment.builds.filter((args) => args[0] === 'buildx').length, 1);
    const touched = new Set(deployment.events.map((e) => e.key));
    for (const key of [
      's3api put-object',
      'ecs register-task-definition',
      'ecs run-task',
      'ecs update-service',
      'rds create-db-snapshot',
    ]) {
      assert.equal(touched.has(key), false, key);
    }
  } finally {
    deployment.cleanup();
  }
});

test('切换沿用预备的镜像：不再构建，按凭证摘要注册候选并走完其余步骤', async () => {
  const deployment = fixture();
  const log = [];
  try {
    const record = await deployEcs(registration, deployment.prepared, {
      aws: deployment.aws,
      spawn: deployment.spawn,
      transaction: hooks(log),
      evidenceRoot: path.join(deployment.dir, 'evidence'),
      replica: { attempts: 1, sleepMs: 0 },
      staged: { releaseId, ref: gitRef, digest },
    });
    assert.equal(deployment.builds.length, 0);
    assert.equal(record.image.image, `${outputs.ecr.RepositoryUri}@${digest}`);
    assert.deepEqual(log, ['assertPrevious', 'afterSwitch', 'verify', 'commit']);
    assert.deepEqual(deployment.state.snapshots, [snapshotId]);
    assert.equal(evidence(deployment.dir).staged, true);
    assert.equal(evidence(deployment.dir).status, 'succeeded');
  } finally {
    deployment.cleanup();
  }
});

test('凭证与仓库摘要或本次 package 不一致：在加锁之前失败，生产未动', async () => {
  for (const staged of [
    { releaseId, ref: gitRef, digest: `sha256:${'e'.repeat(64)}` },
    { releaseId: '20261029-130000-0123456789ab', ref: gitRef, digest },
    { releaseId, ref: 'f'.repeat(40), digest },
  ]) {
    const deployment = fixture();
    try {
      await assert.rejects(
        deployEcs(registration, deployment.prepared, {
          aws: deployment.aws,
          spawn: deployment.spawn,
          transaction: hooks([]),
          staged,
        }),
        /须重新预备/,
      );
      assert.equal(
        deployment.events.some((e) => e.key === 's3api put-object'),
        false,
      );
      assert.equal(deployment.builds.length, 0);
    } finally {
      deployment.cleanup();
    }
  }
});

test('recovery rejects another attempt at the same commit and pins deletion to the read version', () => {
  const target = { bucket: 'b', key: 'k', region: 'us-west-2' };
  const remote = fakeAws({
    's3api head-object': () => ({ Metadata: { attempt: 'new', ref: 'sha' }, ETag: 'v2' }),
    's3api delete-object': () => ({}),
  });
  for (const lockId of [undefined, 'old'])
    assert.throws(() => resumeLock(remote.aws, target, { head: 'sha', lockId }));
  assert.equal(remote.calls.length, 1);
  resumeLock(remote.aws, target, { head: 'sha', lockId: 'new' })();
  assert.deepEqual(remote.calls.at(-1).args.slice(-2), ['--if-match', 'v2']);
});
