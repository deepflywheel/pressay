import { spawn, spawnSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';

/**
 * Isolate the shared components of the host runner.
 *
 * Company-level testing layering (the verification rules) separates cases that require exclusive resources of the host into separate layers.
 * The remaining question is which machine these test cases will run on. The answer is a macOS guest machine that is cold-started from a snapshot each time.
 * It has its own WindowServer, its own TCC database, and its own front-end, so it can be installed with confidence.
 * Event tapping, reading AX, grabbing focus, while human machines are unaffected at all.
 *
 * Three hard facts in implementation. Choosing any one of them will result in a situation where "it seems to be running, but nothing has been tested":
 *
 * The passenger aircraft must have an Aqua/WindowServer session. Without it, there will be no AX session.
 *    `CGEvent.tapCreate` Must return nil quietly. After automatic login in the macOS base image.
 *    This session still exists in Tart's `--no-graphics` mode;
 *    The real probe is responsible for providing mechanical proof.
 * 2. The host cannot automatically attach the viewer. The default UI will take focus. `--vnc-experimental`
 *    Create a screen sharing window for each passenger aircraft, and leave a dead connection after the aircraft is destroyed.
 *    Therefore, use `--no-graphics` for fixation; when visual inspection is required, manually connect to the VNC of the aircraft itself.
 * 3. The command must be executed in the GUI login session of the client machine. SSH sessions are not part of the Aqua sessions and run independently.
 *    Unable to connect to WindowServer; logging out via `launchctl asuser`.
 */

export const BASE_VM = 'df-macos-host-base';
export const RUNNER_VM = `df-macos-host-run-${process.pid}-${Date.now()}`;
export const BASE_IMAGE = 'ghcr.io/cirruslabs/macos-sequoia-base:latest';

/** The established credentials of the cirruslabs base image; the guest machine is disposable and does not carry any confidential information. */
export const GUEST_USER = 'admin';
const GUEST_PASSWORD = 'admin';

const keyDirectory = path.join(homedir(), '.config/deepflywheel/host-vm');
export const keyPath = process.env.DF_HOST_VM_SSH_KEY || path.join(keyDirectory, 'id_ed25519');

/** Replicable local states such as aircraft logs; not stored in the warehouse, and not a factual source. */
const stateDirectory = path.resolve(import.meta.dirname, '../../../../artifacts/host-vm/state');

/** Mount point for shared directories in the aircraft; Tart's directory sharing is fixed here. */
export const GUEST_REPO = '/Volumes/My Shared Files/repo';

export function tart(args, options = {}) {
  return spawnSync('tart', args, { encoding: 'utf8', ...options });
}

export function vmExists(name) {
  const listed = tart(['list', '--format', 'json']);
  if (listed.status !== 0) return false;
  try {
    // Only recognize local VM: Remote images will also appear in the list, treat them as "built base images"
    // It will skip the provision directly and then try to run repeatedly against an unconfigured aircraft, resulting in failures.
    return JSON.parse(listed.stdout).some(
      (vm) => (vm.Name ?? vm.name) === name && (vm.Source ?? vm.source) !== 'oci',
    );
  } catch {
    return false;
  }
}

/**
 * Generate unique keys for use on mobile devices.
 *
 * First connection requires the default password of the mirror; thereafter, always use a key: password for login. Every login must go through this process.
 * The fragile path askpass should not be relied upon in an unattended execution.
 */
export function ensureKey() {
  if (existsSync(keyPath)) return;
  mkdirSync(path.dirname(keyPath), { recursive: true, mode: 0o700 });
  const generated = spawnSync(
    'ssh-keygen',
    ['-t', 'ed25519', '-N', '', '-C', 'deepflywheel-host-vm', '-f', keyPath],
    { encoding: 'utf8' },
  );
  if (generated.status !== 0) throw new Error(`生成密钥失败：${generated.stderr}`);
  chmodSync(keyPath, 0o600);
}

/** One-time askpass: Used only once before loading the public key into the passenger aircraft. */
function askpassScript() {
  const script = path.join(keyDirectory, 'askpass.sh');
  mkdirSync(keyDirectory, { recursive: true, mode: 0o700 });
  writeFileSync(script, `#!/bin/sh\necho '${GUEST_PASSWORD}'\n`);
  chmodSync(script, 0o700);
  return script;
}

const SSH_BASE = [
  '-o',
  'StrictHostKeyChecking=no',
  '-o',
  'UserKnownHostsFile=/dev/null',
  '-o',
  'LogLevel=ERROR',
  '-o',
  'ConnectTimeout=5',
];

export function guestIp(name, timeoutSeconds = 180) {
  const result = tart(['ip', name, '--wait', String(timeoutSeconds)]);
  if (result.status !== 0) {
    throw new Error(
      `拿不到客机 IP：${result.stderr.trim()}\n--- tart 日志 ---\n${vmLogTail(name)}`,
    );
  }
  return result.stdout.trim();
}

/**
 * Execute commands in the passenger aircraft.
 *
 * `gui: true` times, the GUI login session is interrupted by `launchctl asuser`——Anyone who tries to access AX,
 * Both event taps and front-end commands must be executed in this way; otherwise, they will fail with the message "No permission".
 * The real reason is that it simply wasn't in that session at all.
 */
export function guestExec(
  ip,
  command,
  { gui = false, password = false, stdio = 'pipe', retryHandshake = false } = {},
) {
  const shell = `/bin/zsh -lc ${shellQuote(command)}`;
  const wrapped = gui
    ? `sudo launchctl asuser $(id -u ${GUEST_USER}) sudo -u ${GUEST_USER} ${shell}`
    : shell;

  const args = [...SSH_BASE];
  const environment = { ...process.env };
  if (password) {
    args.push('-o', 'PreferredAuthentications=password', '-o', 'PubkeyAuthentication=no');
    environment['SSH_ASKPASS'] = askpassScript();
    environment['SSH_ASKPASS_REQUIRE'] = 'force';
    environment['DISPLAY'] = ':0';
  } else {
    args.push('-i', keyPath, '-o', 'IdentitiesOnly=yes');
  }
  args.push(`${GUEST_USER}@${ip}`, wrapped);

  const options = { encoding: 'utf8', stdio, env: environment };
  return retryHandshake ? runHostSsh(args, options) : spawnSync('ssh', args, options);
}

// Match only OpenSSH client diagnostics emitted before it can open a command channel.
// In particular, a remote test can itself exit 255 and print a timeout on stderr.
function handshakeTimedOut(diagnostic) {
  const lines = diagnostic.trim().split(/\r?\n/u);
  if (
    lines.length === 1 &&
    /^ssh: connect to host \S+ port 22: (?:Operation|Connection) timed out$/u.test(lines[0])
  )
    return true;
  return (
    /^Connection timed out during (?:banner|key) exchange$/u.test(lines[0]) &&
    (lines.length === 1 ||
      (lines.length === 2 && /^Connection to \S+ port 22 timed out$/u.test(lines[1])))
  );
}

export function runHostSsh(
  args,
  options,
  {
    run = spawnSync,
    wait = () => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 500),
  } = {},
) {
  const directory = mkdtempSync(path.join(tmpdir(), 'df-macos-host-ssh-'));
  try {
    for (let attempt = 1; ; attempt++) {
      const log = path.join(directory, String(attempt));
      const result = run('ssh', ['-E', log, ...args], options);
      const diagnostic = existsSync(log) ? readFileSync(log, 'utf8') : '';
      if (
        attempt === 1 &&
        result.status === 255 &&
        !result.signal &&
        !result.error &&
        !result.stdout &&
        !result.stderr &&
        handshakeTimedOut(diagnostic)
      ) {
        console.warn('[host-vm] SSH handshake timeout before dispatch, retrying once');
        wait();
        continue;
      }
      if (diagnostic) {
        if (options.stdio === 'inherit') process.stderr.write(diagnostic);
        else result.stderr = diagnostic + (result.stderr ?? '');
      }
      return result;
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

function shellQuote(value) {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

/**
 * Background launch of passenger aircraft.
 *
 * `--no-graphics` Only prohibits Tart from running in the host with a viewer attached; the passenger aircraft still has full functionality after automatic login.
 * Aqua/WindowServer session. When it’s necessary to access the remote machine visually, manually enter the VNC address of the remote machine.
 */
/**
 * The shared directory is writable, which is a trade-off made after consideration.
 *
 * The real danger lies in the `pnpm run` running in the passenger plane: its dependency state check will determine that reinstallation will result in the deletion of it.
 * The modules directory, which is shared and mounted to the human workspace. This path is at the command level.
 * Elimination - All calls within the passenger aircraft directly invoke the installed executable files, without using the package manager.
 *
 * The read-only mount could have added an extra layer of protection, but when Vite loads configurations, it always packs it into the configuration file at the same level.
 * `node_modules/.vite-temp/`, and this path cannot be configured (`cacheDir` does not cover it). To bypass it
 * The configuration needs to be moved to the client's local machine, and the `import.meta.url` within the configuration will be rewritten as an entry point after packaging.
 * The configuration location allows the alias to silently resolve to the root directory—it's not worth sacrificing silence for a layer of protection.
 */
export function startVm(name, repoRoot, { writable = true } = {}) {
  // Output directly to a file, not stored in a pipeline: If a pipeline filled with unread content, tart would block it.
  // The aircraft shows "starting but then stopping midway," but the real reason is that no one is reviewing its logs.
  mkdirSync(stateDirectory, { recursive: true });
  const log = openSync(vmLogPath(name), 'a');
  // Detach from parent process: When creating a base image, the user needs to activate accessibility features on the guest machine. This step involves crossing over.
  // Multiple command calls. The survival of the passenger aircraft cannot depend on which script has not yet exited.
  const child = spawn('tart', buildTartRunArgs(name, repoRoot, { writable }), {
    stdio: ['ignore', log, log],
    detached: true,
  });
  child.unref();
  return child;
}

export function buildTartRunArgs(name, repoRoot, { writable = true } = {}) {
  const share = writable ? `--dir=repo:${repoRoot}` : `--dir=repo:${repoRoot}:ro`;
  return ['run', name, '--no-graphics', '--no-clipboard', share];
}

/** The proxy will still read the clipboard after the sharing is closed; disable and validate only during the GUI session of the one-time client. */
export function isolateGuestClipboard(ip, { execute = guestExec } = {}) {
  const result = execute(
    ip,
    `
set -eu
service="gui/$(id -u)/org.cirruslabs.tart-guest-agent"
launchctl disable "$service"
if launchctl print "$service" >/dev/null 2>&1; then
  launchctl bootout "$service"
fi
attempt=0
while [ "$attempt" -lt 20 ]; do
  if launchctl print "$service" >/dev/null 2>&1; then
    :
  elif pgrep -u "$(id -u)" -x tart-guest-agent >/dev/null; then
    :
  else
    [ "$?" -eq 1 ] && exit 0
    echo '无法检查客机剪贴板同步代理' >&2
    exit 1
  fi
  attempt=$((attempt + 1))
  sleep 0.1
done
echo '客机剪贴板同步服务或代理仍未退出' >&2
exit 1
`,
    { gui: true, retryHandshake: true },
  );
  if (result.status !== 0) {
    throw new Error(
      `客机剪贴板隔离失败：${result.stderr?.trim() || result.error?.message || '无法确认同步代理已退出'}`,
    );
  }
}

export function vmRunning(name) {
  return tart(['ip', name, '--wait', '1']).status === 0;
}

export function vmLogPath(name) {
  return path.join(stateDirectory, `${name}.log`);
}

/** When the passenger plane doesn't start, bring out Tart's statement instead of just reporting a timeout. */
export function vmLogTail(name, lines = 12) {
  try {
    return readFileSync(vmLogPath(name), 'utf8').trim().split('\n').slice(-lines).join('\n');
  } catch {
    return '(没有 tart 日志)';
  }
}

export function stopVm(name) {
  tart(['stop', name], { stdio: 'ignore' });
}

export async function waitForSsh(ip, { name = null, timeoutMs = 180_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (guestExec(ip, 'true').status === 0) return;
    await new Promise((resolve) => setTimeout(resolve, 3_000));
  }
  const detail = name ? `\n--- tart 日志 ---\n${vmLogTail(name)}` : '';
  throw new Error(`客机 SSH 在超时内没有就绪${detail}`);
}

export function repoRootPath() {
  return path.resolve(import.meta.dirname, '../../../..');
}
