import { desktopArtifacts } from '../scripts/desktop-artifacts.mjs';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_MY_PREFERENCES,
  type AuthUser,
  type DisplayLocale,
  type MyPreferences,
} from '@pressay/contracts';
import { type DesktopDeviceFile } from '../src/main/storage/device-file.js';

const desktopRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * The visual baseline compares structure and surfaces, excluding glyph pixels produced by OS font rasterization.
 * The complete text is saved separately for each test case in the local artifacts directory; the style here only takes effect at the moment of Playwright comparison.
 * Font size, line breaks, placeholders, and layout remain unchanged.
 */
export const visualSnapshotStylePath = fileURLToPath(
  new URL('./visual-snapshot.css', import.meta.url),
);

export { cleanupE2eResources, trackServerConnections } from './resource-cleanup.js';

/**
 * Write the logged local state according to the new local storage layout:
 * `auth.json` There are only sessions associated with the userId, and identities and preferences are stored in `accounts/<id>/account.json`.
 * Local preferences are set in `device.json`. The test case only describes "who, what preferences", and the file format is standardized here.
 */
export interface SignedInFixture {
  readonly token: string;
  readonly user: AuthUser;
  readonly preferences?: Partial<MyPreferences>;
  readonly device?: Partial<DesktopDeviceFile>;
}

export function writeSignedInState(userDataDirectory: string, fixture: SignedInFixture): string {
  writeFileSync(
    path.join(userDataDirectory, 'auth.json'),
    JSON.stringify({
      session: {
        accessToken: fixture.token,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      },
      userId: fixture.user.id,
    }),
    { mode: 0o600 },
  );
  const accountDirectory = path.join(
    userDataDirectory,
    'accounts',
    encodeURIComponent(fixture.user.id),
  );
  mkdirSync(accountDirectory, { recursive: true });
  writeFileSync(
    path.join(accountDirectory, 'account.json'),
    JSON.stringify({
      user: fixture.user,
      preferences: { ...DEFAULT_MY_PREFERENCES, onboardingCompleted: true, ...fixture.preferences },
      pendingPatch: {},
    }),
  );
  writeDeviceState(userDataDirectory, fixture.device ?? {});
  return accountDirectory;
}

/** Local preferences; the interface language is explicitly set to zh-CN by default, and does not change with the system language of the running machine. */
export function writeDeviceState(
  userDataDirectory: string,
  device: Partial<DesktopDeviceFile> & { readonly localeOverride?: DisplayLocale | null } = {},
): void {
  writeFileSync(
    path.join(userDataDirectory, 'device.json'),
    JSON.stringify({ localeOverride: 'zh-CN', ...device }),
  );
}

/** Command sequence for the helper; each test case has a separate userData directory, isolated from each other. */
function helperJournalPath(userDataDirectory: string): string {
  return path.join(userDataDirectory, 'fake-helper-journal.ndjson');
}

/** Host state override; the proxy rereads each request, so any changes made during the execution of the test case take effect immediately. */
function hostGatewayJournalPath(userDataDirectory: string): string {
  return path.join(userDataDirectory, 'host-gateway-journal.ndjson');
}

function speechJournalPath(userDataDirectory: string): string {
  return path.join(userDataDirectory, 'speech-stream-journal.ndjson');
}

function updateJournalPath(userDataDirectory: string): string {
  return path.join(userDataDirectory, 'update-journal.ndjson');
}

export function updaterCalls(userDataDirectory: string): Record<string, unknown>[] {
  try {
    return readFileSync(updateJournalPath(userDataDirectory), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

export function speechStreamCalls(userDataDirectory: string): Record<string, unknown>[] {
  try {
    return readFileSync(speechJournalPath(userDataDirectory), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

/**
 * What this run will do to the host: open external links, write clipboard.
 *
 * Host neutrality means they only fall into the flow of water. Therefore, automation neither pops up in the browser to take the focus nor will it cover it.
 * Developer's clipboard; these behaviors can now be asserted for the first time—in the past, they could only be confirmed by manual clicking.
 */
export function hostGatewayCalls(userDataDirectory: string): Record<string, unknown>[] {
  try {
    return readFileSync(hostGatewayJournalPath(userDataDirectory), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
  } catch {
    return [];
  }
}

export interface HelperScenario {
  /** Complete set of signal simulation keys; defaults to oral binding. */
  readonly pressedKeys?: readonly string[];
  /** Simulate the pressing and releasing of a point by issuing a signal in sequence. */
  readonly tapOnPressSignal?: boolean;
  readonly accessibility?: boolean;
  readonly microphone?: 'granted' | 'denied' | 'restricted' | 'not-determined';
  readonly injectionFails?: boolean;
  /** Host gateway throws an error after recording the write attempt, used to cover the failure of the delivery. */
  readonly clipboardWriteFails?: boolean;
  /** `selection` The selected text after command execution; null indicates no selection, and if rewritten midway, it will be "written back to the previous selected state". */
  readonly selectedText?: string | null;
  readonly context?: Record<string, unknown>;
}

/**
 * Rewrite the host status observed during this run.
 *
 * The authorization of the real host cannot be changed arbitrarily in the test case, so terms like "permission revoked" or "target transferred" are used.
 * In the past, such branches could only be created through automated branches in the product code, or they could simply be left untested.
 */
export function writeHelperScenario(userDataDirectory: string, scenario: HelperScenario): void {
  writeFileSync(scenarioPath(userDataDirectory), JSON.stringify(scenario), 'utf8');
}

function scenarioPath(userDataDirectory: string): string {
  return path.join(userDataDirectory, 'fake-helper-scenario.json');
}

export interface HelperDelivery {
  readonly text: string;
  readonly inserted: boolean;
  readonly reason?: string;
}

/**
 * The actual text delivered to the target during this run.
 *
 * This is a key incremental improvement for the relative real helper: the real helper is written into any foreground on the host.
 * Automation not only fails to assert what has been written, but it also contaminates the windows and clipboard that developers are currently using.
 * Before 0.4.1, e2e could only achieve "equivalent delivery" by using an automated branch in the product code to rewrite and paste content.
 * It is asserted that there is a path that exists only in e2e—target attribution, security input box blocking, and clipboard.
 * None of the tests have been passed. Now, the full and real path is followed during delivery, and the landing point becomes this list of records.
 */
export function helperDeliveries(userDataDirectory: string): HelperDelivery[] {
  let raw: string;
  try {
    raw = readFileSync(helperJournalPath(userDataDirectory), 'utf8');
  } catch {
    return [];
  }
  return raw
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Record<string, unknown>)
    .filter((entry) => entry['cmd'] === 'insert-text')
    .map((entry) => ({
      text: String(entry['text'] ?? ''),
      inserted: entry['inserted'] === true,
      ...(typeof entry['reason'] === 'string' ? { reason: entry['reason'] } : {}),
    }));
}

/** The surrogate helper PID is being managed by the main process; used to send real key status signals from the guest OS. */
export function fakeHelperProcessId(userDataDirectory: string): number | null {
  try {
    const entries = readFileSync(helperJournalPath(userDataDirectory), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const pid = entries.findLast(
      (entry) => entry['cmd'] === 'hello' && typeof entry['pid'] === 'number',
    )?.['pid'];
    return typeof pid === 'number' && Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/**
 * Has the substitute helper been able to translate OS signals into key events?
 *
 * `hello` Being in the journal only indicates that the process is alive; `emitBoundKeys` It also requires that the main process has already issued the command.
 * `watch-keys` (Listening is running) and `configure-key-monitor` (knowing which keys are considered shortcuts)
 * Both arrive asynchronously after the helper starts. Just wait for the PID and send a SIGUSR1; the signal will be silently discarded.
 * The shortcut confirmation message never appears—this is a random issue on the client side, not a product regression.
 */
export function fakeHelperKeyMonitorReady(userDataDirectory: string): boolean {
  try {
    const entries = readFileSync(helperJournalPath(userDataDirectory), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const helloIndex = entries.findLastIndex((entry) => entry['cmd'] === 'hello');
    if (helloIndex < 0) return false;
    const sinceHello = entries.slice(helloIndex + 1).map((entry) => entry['cmd']);
    return sinceHello.includes('watch-keys') && sinceHello.includes('configure-key-monitor');
  } catch {
    return false;
  }
}

/** E2E also uses an independent app identity; the preparation script has version stamps, and only one file read occurs when caching hits. */
export const e2eExecutablePath = execFileSync(
  process.execPath,
  [path.join(desktopRoot, 'scripts/dev/prepare-electron-shell.mjs'), 'e2e'],
  { encoding: 'utf8' },
).trim();

/**
 * Electron's entry point. It cannot receive the app directory to read the `main` in package.json—`main` points to
 * The production version is in the dist directory, while the e2e version is in the dist-e2e directory. The entry point for the profile sub-directory must be explicitly specified.
 */
export const e2eAppEntry = path.join(desktopArtifacts, 'dist-e2e/main/index.js');

/**
 * Environment of the Electron sub-process.
 *
 * The value type of `process.env` is `string | undefined`, while Playwright's `env` only accepts `string`.
 * The runtime is inherently correct—Node constructs envPairs by skipping keys with a value of undefined—so we just need to filter them out here.
 * It's not about changing the behavior, but about making the declared return type true, rather than suppressing the differences with `as`.
 */
export function e2eEnvironment(
  userDataDirectory: string,
  extra: NodeJS.ProcessEnv = {},
): Record<string, string> {
  const merged: NodeJS.ProcessEnv = {
    ...process.env,
    ...extra,
    PRESSAY_E2E: '1',
    PRESSAY_E2E_USER_DATA_DIR: userDataDirectory,
    PRESSAY_FAKE_HELPER_JOURNAL: helperJournalPath(userDataDirectory),
    PRESSAY_FAKE_HELPER_SCENARIO: scenarioPath(userDataDirectory),
    PRESSAY_HOST_GATEWAY_JOURNAL: hostGatewayJournalPath(userDataDirectory),
    PRESSAY_HOST_GATEWAY_SCENARIO: scenarioPath(userDataDirectory),
    PRESSAY_FAKE_SPEECH_JOURNAL: speechJournalPath(userDataDirectory),
    PRESSAY_UPDATE_JOURNAL: updateJournalPath(userDataDirectory),
  };
  return Object.fromEntries(
    Object.entries(merged).filter(([, value]) => value !== undefined),
  ) as Record<string, string>;
}
