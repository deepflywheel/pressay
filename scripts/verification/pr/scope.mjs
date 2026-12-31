import { isDeepStrictEqual } from 'node:util';
import { execFileSync } from 'node:child_process';
import { loadWorkspacePackagesAtRef } from '../../../scripts/toolchain/scripts/agent-delivery/config.mjs';
import { dependencyClosure } from '../../../scripts/toolchain/scripts/verification.mjs';
import { isAttestationInput } from '../../../scripts/toolchain/scripts/agent-delivery/app-scope.mjs';

const appPlatforms = {
  admin: [],
  desktop: ['macos', 'windows'],
  docs: [],
  mobile: ['android', 'harmony', 'ios'],
  server: [],
  web: [],
};
// Only copy inputs that cannot change the native bridges or the platform projects.
const listing =
  /^store\/(?:app-store\/(?:en-US|zh-Hans|zh-Hant)|play-store\/(?:en-US|zh-CN|zh-TW))\.json$/u;
const helpPane =
  /^apps\/desktop\/src\/renderer\/hub\/(?:settings\/help-pane\.tsx|contact-dialog\.tsx|community\/(?:discord|wechat)\.png)$/u;
const home =
  /^apps\/web\/src\/(?:content\/home(?:-examples)?\.ts|styles\/home(?:-scenes|-privacy)?\.css|components\/home-(?:devices|modes|page|privacy)\.astro)$/u;

// Static product copy and page-local views can use the transaction suite.
// Shared CSS, account controls, routing and client libraries keep every matrix.
const transactionPage =
  /^apps\/web\/src\/(?:content\/(?:billing|pricing|login)\.ts|react\/(?:billing(?:-success|-management|-offer|-account-actions|-icon|-session)?|desktop-login|login-flow|pricing-cards)\.tsx|components\/(?:billing|pricing|desktop-login|localized-login)-page\.astro)$/u;

export function desktopVersionOnly(previous, current) {
  return (
    /^\d+\.\d+\.\d+$/u.test(current.version) &&
    previous.version !== current.version &&
    isDeepStrictEqual({ ...previous, version: current.version }, current)
  );
}

function nativePlatforms(app, relative) {
  if (app === 'mobile') {
    if (['scripts/harmony.mjs', 'scripts/verification/harmony-cli.test.mjs'].includes(relative))
      return ['harmony'];
    if (relative === 'README.md') return [];
    if (relative.startsWith('harmony/') || relative === 'metro.harmony.config.js')
      return ['harmony'];
    if (relative.startsWith('android/')) return ['android'];
    if (relative.startsWith('ios/')) return ['ios'];
    // These files are only read by the public Vitest entry point; they are not read during native compilation and packaging.
    if (relative.startsWith('tests/') || /^src\/.*\.test\.tsx?$/u.test(relative)) return [];
  }
  if (app === 'desktop') {
    if (relative === 'tests/guards/macos-text-injector.test.ts') return ['macos'];
    if (relative.startsWith('native/windows-helper/')) return ['windows'];
    if (/^native\/mac-(?:helper|panel)\//u.test(relative)) return ['macos'];
  }
  // Only narrow the root directory that is exclusively for the platform, with public scripts, configurations, and bridging to be conservatively covered on both ends.
  return appPlatforms[app];
}

// Only exact CLI aliases qualify. Dependency, lifecycle and toolchain changes stay global.
export function harmonyAliasesOnly(previous, current) {
  const strip = (manifest) => {
    const copy = structuredClone(manifest);
    for (const [key, value] of Object.entries(copy.scripts ?? {})) {
      const match = /^harmony:([a-z-]+)$/u.exec(key);
      if (match && value === 'node apps/mobile/scripts/harmony.mjs ' + match[1])
        delete copy.scripts[key];
    }
    return copy;
  };
  return (
    !isDeepStrictEqual(previous, current) && isDeepStrictEqual(strip(previous), strip(current))
  );
}

export function selectPullRequestScope(
  files,
  before,
  after,
  aliasesOnly = false,
  versionOnly = false,
) {
  const selectedApps = new Set(),
    platforms = new Set(),
    productPackages = new Set();
  const reasons = {};
  const full = new Set();
  const addReason = (target, file) => (reasons[target] ??= new Set()).add(file);
  const addApp = (app, file, affectedPlatforms = appPlatforms[app]) => {
    selectedApps.add(app);
    addReason(app, file);
    for (const platform of affectedPlatforms) {
      // HAP verification has a dedicated step outside release-platform selection.
      if (platform !== 'harmony') platforms.add(platform);
      addReason(platform, file);
    }
  };
  const oldByDirectory = new Map(before.map((pkg) => [pkg.directory, pkg]));
  const byDirectory = new Map(after.map((pkg) => [pkg.directory, pkg]));
  const consumerGraphs = [before, after].map((graph) =>
    graph.map((pkg) => [pkg, dependencyClosure(pkg, graph)]),
  );
  let attestation = false;

  const copyOnly = files.every(
    (file) =>
      file === 'apps/mobile/src/ui/generated-localizations.json' ||
      (file.startsWith('apps/mobile/') && listing.test(file.slice('apps/mobile/'.length))),
  );
  const desktopInfrastructure = new Set([
    'scripts/toolchain/scripts/e2e-vm/provision-base.sh',
    'scripts/verification/e2e/desktop-mirror-inputs.mjs',
    'tests/repository/e2e-mirror-inputs.test.mjs',
  ]);
  for (const file of files) {
    if (file === '.github/workflows/notify-slack-on-pr-merge.yml') {
      addReason('repository', file);
      continue;
    }
    if (file === 'package.json' && aliasesOnly) {
      addApp('mobile', file, ['harmony']);
      addReason('repository', file);
      continue;
    }
    if (
      /^(?:README|CONTRIBUTING|CODE_OF_CONDUCT|SECURITY|THIRD_PARTY_NOTICES)\.md$/u.test(file) ||
      (/^tests\/repository\/[^/]+\.test\.mjs$/u.test(file) && !desktopInfrastructure.has(file))
    ) {
      addReason('repository', file);
      continue;
    }
    if (/^tests\/server\/[^/]+\.test\.ts$/u.test(file)) {
      addApp('server', file);
      addReason('productTests', file);
      continue;
    }
    if (file === 'scripts/toolchain/scripts/windows-host/channel.mjs') {
      addApp('desktop', file, ['windows']);
      addReason('repository', file);
      addReason('releaseTests', file);
      continue;
    }
    if (
      [
        'scripts/distribution/transaction/attestation.mjs',
        'scripts/distribution/transaction/attestation.test.mjs',
        'scripts/distribution/transaction/acceptance-migration.test.mjs',
      ].includes(file)
    ) {
      // Attestation runs all release tests and reverse-checks every desktop
      // and mobile bundle, regardless of any narrower app selections.
      attestation = true;
      addReason('attestation', file);
      addReason('repository', file);
      continue;
    }
    // Release orchestration is exercised by release regressions, repository and
    // desktop packaging tests. No client binary consumes these scripts.
    if (
      [
        'scripts/toolchain/scripts/deployment/registrations.mjs',
        'scripts/toolchain/scripts/deployment/release.mjs',
      ].includes(file) ||
      /^scripts\/distribution\/(?:publish-release|transaction\/(?:run|state|site-pointers|acceptance-candidate|website-projection)(?:\.test)?)\.mjs$/u.test(
        file,
      )
    ) {
      addApp('desktop', file, []);
      addReason('releaseTests', file);
      addReason('repository', file);
      continue;
    }
    if (desktopInfrastructure.has(file)) {
      addApp('desktop', file, ['macos']);
      addReason('repository', file);
      continue;
    }
    if (isAttestationInput(file)) {
      attestation = true;
      addReason('attestation', file);
      continue;
    }
    if (/^(?:docs\/)?contracts\//u.test(file)) {
      full.add(file);
      continue;
    }
    if (file === 'config/seo/gate.json') {
      addApp('web', file);
      continue;
    }
    const environment = /^env\/(admin|desktop|docs|mobile|server|web)\//u.exec(file);
    if (environment) addApp(environment[1], file);
    else if (file.startsWith('env/')) full.add(file);
    if (file.startsWith('docs/')) {
      addReason('repository', file);
      continue;
    }
    if (environment || file.startsWith('artifacts/')) continue;

    const relative = file;
    const app = /^apps\/([^/]+)\/(.*)$/u.exec(relative);
    if (app && Object.hasOwn(appPlatforms, app[1]) && byDirectory.has('apps/' + app[1])) {
      if (copyOnly) {
        const generated = app[2] === 'src/ui/generated-localizations.json';
        addApp('mobile', file, generated ? ['harmony'] : []);
        addReason('mobileCopy', file);
        if (generated) addReason('mobileBundle', file);
      } else if (helpPane.test(file) || (file === 'apps/desktop/package.json' && versionOnly)) {
        addApp('desktop', file, ['macos']);
        addReason('desktopUi', file);
      } else addApp(app[1], file, nativePlatforms(app[1], app[2]));
      if (app[1] === 'mobile' && listing.test(app[2])) addReason('releaseTests', file);
      if (home.test(file)) addReason('homePage', file);
      if (transactionPage.test(file)) addReason('transactionPage', file);
      // Web output tests check documentation links against the built documentation site.
      if (app[1] === 'docs') addApp('web', file);
      continue;
    }

    const group = /^(packages\/[^/]+)\//u.exec(relative);
    const current = group && byDirectory.get(group[1]);
    const previous = group && oldByDirectory.get(group[1]);
    if (!current || (previous && current.name !== previous.name)) {
      full.add(file);
      continue;
    }

    productPackages.add(current.name);
    addReason(current.name, file);
    for (const graph of consumerGraphs) {
      for (const [consumer, dependencies] of graph) {
        if (!dependencies.has(current.name)) continue;
        const owner = consumer.directory.split('/').at(-1);
        const currentConsumer = byDirectory.get(consumer.directory);
        if (!currentConsumer || currentConsumer.name !== consumer.name) {
          full.add(file);
        } else if (consumer.directory === 'apps/' + owner && Object.hasOwn(appPlatforms, owner)) {
          addApp(owner, file);
        } else if (consumer.directory.startsWith('packages/')) {
          productPackages.add(currentConsumer.name);
          addReason(currentConsumer.name, file);
        }
      }
    }
  }

  if (full.size) {
    for (const file of full) addReason('full', file);
  }
  if (
    !full.size &&
    !selectedApps.size &&
    !productPackages.size &&
    !attestation &&
    !reasons.repository
  )
    throw new Error('PR 未命中 Pressay 验证范围');
  return {
    full: full.size > 0,
    apps: full.size ? Object.keys(appPlatforms) : [...selectedApps].sort(),
    platforms: full.size ? ['android', 'ios', 'macos', 'windows'] : [...platforms].sort(),
    productPackages: [...productPackages].sort(),
    attestation,
    reasons: Object.fromEntries(
      Object.entries(reasons).map(([target, paths]) => [target, [...paths].sort()]),
    ),
  };
}

export function pullRequestScope(base, head, packages, gitRoot) {
  if (![base, head].every((ref) => /^[a-f0-9]{40}$/u.test(ref ?? '')))
    throw new Error('PR 提交范围无效');
  const git = (args) =>
    execFileSync('git', args, { cwd: gitRoot, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  git(['merge-base', '--is-ancestor', base, head]);
  const files = git(['diff', '--no-renames', '--name-only', '-z', base, head])
    .split('\0')
    .filter(Boolean);
  // On main or without a usable comparison, prove the complete candidate.
  if (!files.length)
    return {
      full: true,
      apps: Object.keys(appPlatforms),
      platforms: ['android', 'ios', 'macos', 'windows'],
      productPackages: [],
      attestation: true,
      reasons: { full: [] },
    };
  const aliasesOnly =
    files.includes('package.json') &&
    harmonyAliasesOnly(
      JSON.parse(git(['show', base + ':package.json'])),
      JSON.parse(git(['show', head + ':package.json'])),
    );
  const manifest = 'apps/desktop/package.json';
  const versionOnly =
    files.includes(manifest) &&
    desktopVersionOnly(
      JSON.parse(git(['show', base + ':' + manifest])),
      JSON.parse(git(['show', head + ':' + manifest])),
    );
  return selectPullRequestScope(
    files,
    loadWorkspacePackagesAtRef(git, base),
    packages,
    aliasesOnly,
    versionOnly,
  );
}
