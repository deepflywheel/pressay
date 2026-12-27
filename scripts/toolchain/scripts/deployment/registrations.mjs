import path from 'node:path';
import { readFileSync } from 'node:fs';
import { privateEnvironmentFile, privateInput } from '../../../runtime/private-inputs.mjs';
import { loadProductCapability } from '../product-integration.mjs';
import { validateInFlightDeclarations } from './in-flight.mjs';
import { validateServiceRegistrations } from './service-identity.mjs';
const gitRoot = path.resolve(import.meta.dirname, '../../../..');
const fromGit = (...parts) => path.join(gitRoot, ...parts);
const copy = (source, target = '.') => ({ source, target });
const serverMaterialization = (packageName, overlays = []) => ({
  kind: 'pnpm-deploy',
  packageName,
  include: ['package.json', 'node_modules'],
  overlays,
});
export const registrations = {
  pressay: {
    id: 'pressay',
    appKey: 'DF-A0000',
    product: 'pressay',
    scope: 'shared',
    host: 'aws-prod-ecs',
    // Container Runtime Interface (the deployment configuration): Resource identifiers only take stack output. Here, only the stack name and region are registered.
    target: {
      kind: 'ecs',
      container: 'server',
      releaseRoot: '/srv/release',
    },
    runtimeId: 'pressay',
    entry: 'bin/start',
    releaseTransaction: fromGit('scripts/distribution/transaction/run.mjs'),
    verify: ['pnpm', ['run', 'verify', '--gate', 'default']],
    // Clear the build output of each package within the closure before building: tsc does not clean up the output, and the modules left from the old branch will be released with the update.
    build: [
      'node',
      [
        'scripts/distribution/transaction/clean-build.mjs',
        '@pressay/server...',
        '@pressay/admin...',
        '@pressay/web...',
        '@pressay/docs',
      ],
    ],
    buildEnvFeeds: {
      PRESSAY_ANDROID_RELEASE_VERSION: 'https://pressay.ai/releases/android/latest-android.yml',
      PRESSAY_MACOS_RELEASE_VERSION: 'https://pressay.ai/releases/desktop/macos/latest-mac.yml',
      PRESSAY_WINDOWS_RELEASE_VERSION: 'https://pressay.ai/releases/desktop/windows/latest.yml',
    },
    apps: {
      server: {
        requiredEnv: [
          // Official releases require all three review identities even though self-hosting can omit them.
          'PRESSAY_STORE_REVIEW_IOS_EMAIL',
          'PRESSAY_STORE_REVIEW_IOS_OTP',
          'PRESSAY_STORE_REVIEW_GOOGLE_PLAY_EMAIL',
          'PRESSAY_STORE_REVIEW_GOOGLE_PLAY_OTP',
          'PRESSAY_STORE_REVIEW_HARMONYOS_EMAIL',
          'PRESSAY_STORE_REVIEW_HARMONYOS_OTP',
          'PRESSAY_CORS_ALLOWED_ORIGINS',
          'PRESSAY_SPEECH_FILE_API_KEY',
          'PRESSAY_BILLING_ENABLED',
          'PRESSAY_STRIPE_ALIPAY_RECURRING_ENABLED',
          'PRESSAY_STORE_BILLING_APPLE_ENABLED',
          'PRESSAY_STORE_BILLING_GOOGLE_PLAY_ENABLED',
          'DATABASE_URL',
          'PRESSAY_LLM_1_PROVIDER',
          'PRESSAY_LLM_1_MODEL',
          'PRESSAY_LLM_1_TIMEOUT_MS',
          'PRESSAY_LLM_2_PROVIDER',
          'PRESSAY_LLM_2_MODEL',
          'PRESSAY_LLM_2_TIMEOUT_MS',
          'PRESSAY_LLM_3_PROVIDER',
          'PRESSAY_LLM_3_MODEL',
          'PRESSAY_LLM_3_BASE_URL',
          'PRESSAY_LLM_3_API_KEY',
          'PRESSAY_LLM_3_TIMEOUT_MS',
          'PRESSAY_MAIL_PROVIDER',
          'PRESSAY_MAIL_FALLBACK_PROVIDER',
          'PRESSAY_MAIL_FROM',
          'PRESSAY_MAIL_RESEND_API_KEY',
          'PRESSAY_MAIL_DIRECTMAIL_SMTP_HOST',
          'PRESSAY_MAIL_DIRECTMAIL_SMTP_PASSWORD',
          'PRESSAY_MAIL_DIRECTMAIL_SMTP_USER',
          'PRESSAY_ASR_1_PROVIDER',
          'PRESSAY_ASR_1_MODEL',
          'PRESSAY_ASR_1_API_KEY',
          'NODE_ENV',
          'PRESSAY_AUTH_ADMIN_EMAIL_ALLOWLIST',
          'PRESSAY_AUTH_SESSION_SIGNING_KEY',
          'PRESSAY_CLOUDFRONT_ORIGIN_VERIFY_KEY',
        ],
        // Task-defined injection by region (the deployment configuration「run-time injection»), must not appear in ciphertext at the same time.
        runtimeEnv: [
          'HOST',
          'PORT',
          'PRESSAY_LLM_REGION',
          'PRESSAY_LLM_BASE_URL',
          'PRESSAY_LLM_FALLBACK_REGION',
          'PRESSAY_FEEDBACK_AUDIO_BUCKET',
          'PRESSAY_FEEDBACK_AUDIO_REGION',
        ],
        runtimeEnvAliases: {
          PRESSAY_LLM_REGION: 'DF_LLM_REGION',
          PRESSAY_LLM_BASE_URL: 'DF_LLM_BASE_URL',
        },
        materialization: serverMaterialization('@pressay/server', [
          copy(fromGit('artifacts/server/build/dist'), 'dist'),
        ]),
      },
      admin: {
        materialization: {
          kind: 'copy',
          copies: [copy(fromGit('apps/admin/dist'))],
        },
      },
      web: {
        materialization: {
          kind: 'copy',
          copies: [
            copy(fromGit('artifacts/web/build/dist')),
            copy(fromGit('artifacts/docs/build/dist'), 'docs'),
          ],
        },
      },
    },
    processes: [
      {
        id: 'server',
        legacyName: 'pressay-server',
        app: 'server',
        // Real-time Oral Channel (ws); Budget is included in the product behavior.
        inFlight: {
          carries: true,
          drainBudgetMs: 10_000,
          evidence: fromGit('apps/server/tests/speech-runs/speech-flow-shutdown.test.ts'),
        },
        command: 'exec node "$DF_RELEASE_ROOT/apps/server/dist/main.js"',
      },
    ],
    // Migration is a one-time task before release (the release procedure "Container Release Transaction").
    migrate: {
      app: 'server',
      command: 'exec node "$DF_RELEASE_ROOT/apps/server/dist/migrate.js" apply',
    },
    healthcheck: ['curl -fsS http://127.0.0.1:50013/readyz >/dev/null'],
    rollback: 'ecs-task-definition',
  },
};
export function getRegistration(
  id,
  { operation = 'inspect', environment = process.env, root = gitRoot } = {},
) {
  const base = registrations[id];
  if (!base) {
    throw new Error(
      `未知 deployment registration：${id}；可选值：${Object.keys(registrations).join(', ')}`,
    );
  }
  if (base.product !== 'pressay' || base.target?.kind !== 'ecs') return base;
  const file =
    environment.DF_PRESSAY_DEPLOYMENT_TARGET ??
    privateInput('config/deployment-target.json', environment);
  if (!file && operation === 'deploy')
    throw new Error('请提供 DF_PRESSAY_DEPLOYMENT_TARGET 或使用内部发布入口');
  const { applicationKey, runtimeId, ...configuredTarget } = file
    ? JSON.parse(readFileSync(file, 'utf8'))
    : {};
  const target = { ...base.target, ...configuredTarget };
  if (target.dockerfile)
    target.dockerfile = path.resolve(path.dirname(path.resolve(file)), target.dockerfile);
  if (operation === 'deploy' && !target.dockerfile) throw new Error('部署目标必须声明 dockerfile');
  const deploymentFingerprint = environment.DF_PRESSAY_DEPLOYMENT_FINGERPRINT;
  if (deploymentFingerprint && !/^[a-f0-9]{64}$/u.test(deploymentFingerprint))
    throw new Error('部署配置摘要无效');
  const serverEnvironment =
    environment.DF_PRESSAY_SERVER_ENV ?? privateEnvironmentFile('server', 'prod', environment);
  const server = {
    ...base.apps.server,
    ...(serverEnvironment ? { environment: serverEnvironment } : {}),
  };
  const registration = {
    ...base,
    appKey: applicationKey ?? base.appKey,
    runtimeId: runtimeId ?? base.runtimeId,
    target,
    deploymentFingerprint,
    apps: { ...base.apps, server },
  };
  validateServiceRegistrations({ [id]: registration });
  if (registration.retired && operation === 'deploy') {
    throw new Error(`${id} 已退役，禁止生产部署；恢复服务须重新获得人类授权并更新登记`);
  }
  if (!registration.productProfile) return registration;
  const adapt = loadProductCapability(registration.product, 'deployment', root);
  if (!adapt) throw new Error(`${id} 缺少产品发布适配`);
  const selected = adapt({ registration, operation, environment });
  if (!selected || selected.id !== registration.id || selected.product !== registration.product) {
    throw new Error(`${id} 产品发布适配改变了 registration 身份或归属`);
  }
  validateServiceRegistrations({ [id]: selected });
  validateInFlightDeclarations({ [id]: selected });
  return selected;
}
