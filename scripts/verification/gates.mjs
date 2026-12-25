import { IOS_SIMULATOR_REQUIREMENTS } from '../../apps/mobile/scripts/ios-test-requirements.mjs';

export {
  parsePressayReleasePlatforms,
  selectedPressayReleasePlatforms,
} from '../distribution/release-platforms.mjs';
/**
 * `platform` Bind the access control to a platform execution environment (platform-routing.mjs's adjudication key):
 * When the environment is missing on the local machine, the access control is recorded as "not executed" instead of failing; except for named machines registered as mandatory capabilities.
 * "null" indicates that the access control is not bound to the platform environment: the default acceptance is always executed, and there is a host fallback for the macOS desktop channel.
 */
const gate = (definition) =>
  Object.freeze({
    ...definition,
    releasePlatform: definition.releasePlatform ?? null,
    platform: definition.platform ?? null,
    resources: Object.freeze([...definition.resources]),
    rawCommand: Object.freeze({
      ...definition.rawCommand,
      args: Object.freeze([...definition.rawCommand.args]),
    }),
  });

export const PRESSAY_PREFLIGHT_RESOURCES = Object.freeze(['windows-host', 'worktree']);
export const PRESSAY_PREFLIGHT_COMMAND = Object.freeze({
  command: 'node',
  args: Object.freeze(['scripts/verification/preflight/run.mjs']),
});

export const PRESSAY_GATE_DEFINITIONS = Object.freeze([
  gate({
    id: 'default',
    app: null,
    script: 'verify',
    resources: ['worktree'],
    requiresPreflight: true,
    localCi: true,
    humanVisible: true,
    rawCommand: {
      command: 'pnpm',
      args: ['exec', 'node', 'scripts/runtime/run-local.mjs', '--script', 'verify:checks'],
    },
  }),
  gate({
    // The website's browser E2E is achieved using a headless browser to perform local previewing, without affecting the user session, and without requiring a host that doesn't have it.
    // runtime; the three questions routed by the machine are always executed in the current host, and do not accept df-macos-e2e.
    id: 'web-e2e',
    app: 'web',
    script: 'verify:web-e2e',
    resources: ['worktree'],
    requiresPreflight: true,
    localCi: true,
    humanVisible: true,
    rawCommand: {
      command: 'pnpm',
      args: ['--dir', 'apps/web', 'run', 'test:e2e'],
    },
  }),
  gate({
    id: 'ios-host',
    releasePlatform: 'ios',
    app: 'mobile',
    platform: 'ios-host',
    platformRequirements: IOS_SIMULATOR_REQUIREMENTS,
    script: 'verify:ios-host',
    resources: ['ios-host', 'worktree'],
    requiresPreflight: true,
    localCi: true,
    humanVisible: true,
    rawCommand: {
      command: 'pnpm',
      args: ['--dir', 'apps/mobile', 'run', 'test:ios:xctest'],
    },
  }),
  gate({
    // For official release only; does not enter the regular Local CI based on app selection, and does not add any public root commands.
    id: 'ios-ticket-lifecycle',
    releasePlatform: 'ios',
    app: 'mobile',
    platform: 'ios-host',
    platformRequirements: IOS_SIMULATOR_REQUIREMENTS,
    script: null,
    resources: ['ios-host', 'worktree'],
    requiresPreflight: true,
    localCi: false,
    humanVisible: false,
    rawCommand: {
      command: 'pnpm',
      args: ['--dir', 'apps/mobile', 'run', 'test:ios:ticket-lifecycle'],
    },
  }),
  gate({
    id: 'macos-host',
    releasePlatform: 'macos',
    app: 'desktop',
    script: 'verify:macos-host',
    resources: ['df-macos-host', 'macos-desktop', 'worktree'],
    requiresPreflight: true,
    localCi: true,
    humanVisible: true,
    rawCommand: {
      command: 'node',
      args: ['scripts/toolchain/scripts/host-vm/run.mjs'],
    },
  }),
  gate({
    id: 'windows-helper',
    releasePlatform: 'windows',
    app: 'desktop',
    platform: 'windows-host',
    script: 'verify:windows-helper',
    resources: ['windows-host', 'worktree'],
    requiresPreflight: true,
    localCi: true,
    humanVisible: true,
    rawCommand: {
      command: 'pnpm',
      args: ['--dir', 'apps/desktop', 'run', 'test:windows-host'],
    },
  }),
  gate({
    id: 'windows-package',
    releasePlatform: 'windows',
    app: 'desktop',
    platform: 'windows-host',
    script: 'verify:windows-package',
    resources: ['windows-host', 'worktree'],
    requiresPreflight: true,
    localCi: false,
    humanVisible: true,
    rawCommand: {
      command: 'pnpm',
      args: ['run', 'package:win:offline-test'],
    },
  }),
  gate({
    id: 'macos-update',
    releasePlatform: 'macos',
    app: 'desktop',
    script: 'verify:macos-update',
    resources: ['df-macos-e2e', 'macos-desktop', 'worktree'],
    requiresPreflight: true,
    localCi: false,
    humanVisible: true,
    rawCommand: {
      command: 'node',
      args: ['apps/desktop/scripts/mac-package/run-mac-update-smoke.mjs'],
    },
  }),
  gate({
    id: 'e2e',
    releasePlatform: 'macos',
    app: 'desktop',
    script: 'verify:e2e',
    resources: ['df-macos-e2e', 'macos-desktop', 'worktree'],
    requiresPreflight: true,
    localCi: true,
    humanVisible: true,
    rawCommand: {
      command: 'node',
      args: ['scripts/verification/e2e/run-desktop-e2e.mjs'],
    },
  }),
]);

export const PRESSAY_RELEASE_GATE_IDS = Object.freeze(PRESSAY_GATE_DEFINITIONS.map(({ id }) => id));

export const PRESSAY_LOCAL_CI_GATE_DEFINITIONS = Object.freeze(
  PRESSAY_GATE_DEFINITIONS.filter(({ localCi }) => localCi),
);

const byId = new Map(PRESSAY_GATE_DEFINITIONS.map((definition) => [definition.id, definition]));
if (byId.size !== PRESSAY_GATE_DEFINITIONS.length) {
  throw new Error('Pressay gate id 必须唯一');
}
export function pressayGateById(id) {
  const definition = byId.get(id);
  if (!definition) throw new Error(`未知 Pressay gate：${String(id)}`);
  return definition;
}

export const includesPressayReleaseGate = (gate, platforms = null) =>
  platforms === null || gate.releasePlatform === null || platforms.includes(gate.releasePlatform);
export const pressayPreflightResources = (platforms = null) =>
  platforms !== null && !platforms.includes('windows') ? ['worktree'] : PRESSAY_PREFLIGHT_RESOURCES;

export function pressayReleaseVerificationApps(platforms = null) {
  if (platforms === null) return null;
  return [
    ...(process.platform === 'win32' && process.env.DF_PRESSAY_RELEASE_BACKEND === '0'
      ? []
      : ['admin', 'server']),
    'web',
    ...(platforms.some((p) => ['macos', 'windows'].includes(p)) ? ['desktop'] : []),
    ...(platforms.some((p) => ['ios', 'android'].includes(p)) ? ['mobile'] : []),
  ].sort();
}

export function pressayGateDefinitionsForTarget(target, platforms = null) {
  const ids = target === 'release' ? PRESSAY_RELEASE_GATE_IDS : [target];
  return ids
    .map(pressayGateById)
    .filter(
      (definition) => target !== 'release' || includesPressayReleaseGate(definition, platforms),
    );
}
