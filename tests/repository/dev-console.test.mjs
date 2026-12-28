import assert from 'node:assert/strict';
import test from 'node:test';
import { spawnSync } from 'node:child_process';
import { stripVTControlCharacters as plain } from 'node:util';
import manifest from '../../package.json' with { type: 'json' };
import { ConsoleModel, parseLine } from '../../scripts/development/dev-console.mjs';

test('The console and plain stream run the same four Turbo tasks with task prefixes', () => {
  const { dev, 'dev:stream': stream } = manifest.dfLocalScripts;
  assert.match(dev, /dev-console\.mjs run dev --ui=stream --log-order=stream --log-prefix=task/);
  assert.equal(dev.replace('development/dev-console', 'toolchain/scripts/turbo'), stream);
  for (const app of ['desktop', 'server', 'web', 'admin'])
    assert.ok(dev.includes('--filter=@pressay/' + app));
});

test('Desktop stays focused while server errors and build progress arrive', () => {
  const model = new ConsoleModel();
  model.add('\x1b[36m@pressay/desktop:dev:\x1b[0m ready');
  model.add('@pressay/contracts:build: building');
  model.add('@pressay/server:dev: TypeError: bad request');
  const screen = plain(model.frame(115, 16));
  assert.match(screen, /ready/);
  assert.match(screen, /Server +!1/);
  assert.doesNotMatch(screen, /building|bad request/);
  model.key('e', {});
  assert.match(plain(model.frame(100, 10)), /\[Server\] TypeError: bad request/);
  model.key('b', {});
  assert.match(plain(model.frame(100, 10)), /contracts:build: building/);
  model.key('s', {});
  assert.match(plain(model.frame(100, 10)), /ready[\s\S]*building[\s\S]*bad request/);
});

const daemonMessage =
  '[7350:1228/092750.162047:ERROR:sandbox/mac/system_services.cc:35] SetApplicationIsDaemon: Error Domain=NSOSStatusErrorDomain Code=-50 "paramErr: error in user parameter list" (-50)';

test('Desktop and All show the original macOS daemon diagnostic as a warning without error badges', () => {
  const model = new ConsoleModel();
  model.add('@pressay/desktop:dev: ' + daemonMessage);
  for (const key of ['1', '5']) {
    model.key(key, {});
    const screen = plain(model.frame(250, 12));
    assert.ok(screen.includes('[Warning] ' + daemonMessage));
    assert.match(screen, /Errors 0/);
    assert.doesNotMatch(screen, /Desktop +!1/);
  }
  assert.equal(model.logs.get('Desktop')[0].text, daemonMessage);
  assert.equal(model.logs.get('Errors').length, 0);
  model.add('@pressay/desktop:dev: Error: audio capture failed');
  assert.deepEqual(
    model.logs.get('Errors').map((entry) => entry.text),
    ['Error: audio capture failed'],
  );
});

test('Other sources, statuses, locations and additional errors keep their error classification', () => {
  for (const line of [
    '@pressay/server:dev: ' + daemonMessage,
    '@pressay/desktop:build: ' + daemonMessage,
    ...[
      daemonMessage.replaceAll('-50', '-51'),
      daemonMessage.replace('cc:35', 'cc:36'),
      daemonMessage.replace('SetApplicationIsDaemon', 'OtherOperation'),
      daemonMessage.replace('ERROR:', 'FATAL:'),
      daemonMessage + ' Uncaught Error: audio service crashed',
    ].map((message) => '@pressay/desktop:dev: ' + message),
  ]) {
    assert.equal(parseLine(line).error, true, line);
  }
});

test('Compact navigation and search survive resize without replaying terminal control sequences', () => {
  const model = new ConsoleModel();
  model.key(undefined, { name: 'down' });
  model.add('@pressay/server:dev: http://localhost\x1b[?1003h\x1b[2J');
  model.add('@pressay/server:dev: other');
  for (const key of '/HTTP') model.key(key, {});
  for (const [width, height] of [
    [40, 6],
    [139, 29],
  ]) {
    const frame = model.frame(width, height);
    assert.equal(frame.split('\r\n').length, height);
    assert.match(frame, /http:\/\/localhost/);
    assert.doesNotMatch(frame, /other|1003h|\[2J/);
  }
  model.key(undefined, { name: 'escape' });
  assert.match(model.frame(100, 10), /other/);
  assert.match(model.frame(20, 2), /Enlarge/);
  assert.equal(parseLine('@pressay/web:dev: 0 errors').error, false);
});

test('Paging freezes wrapped rows until End and history remains bounded', () => {
  const model = new ConsoleModel();
  for (let i = 0; i < 1600; i++) model.add('@pressay/desktop:dev: ' + i);
  assert.equal(model.logs.get('Desktop').length, 1500);
  model.add('@pressay/desktop:dev: START' + 'x'.repeat(100) + 'TAIL');
  model.frame(40, 4);
  model.key(undefined, { name: 'pageup' });
  const paused = model.frame(40, 4);
  assert.match(paused, /START/);
  model.add('@pressay/desktop:dev: newest');
  assert.equal(model.frame(40, 4), paused);
  model.key(undefined, { name: 'end' });
  assert.match(model.frame(40, 4), /newest/);
});

const consoleUrl = new URL('../../scripts/development/dev-console.mjs', import.meta.url);
const fixture = `import {runConsole} from '${consoleUrl}';
runConsole(process.execPath,['-e','console.log("@pressay/web:dev: fixture");process.exitCode=7']);`;

test('Redirected output preserves the task prefix and child exit code without terminal controls', () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', fixture], {
    encoding: 'utf8',
  });
  assert.equal(result.status, 7, result.stderr);
  assert.equal(result.stdout.trim(), '@pressay/web:dev: fixture');
});

test(
  'macOS terminal disables mouse tracking and restores the main screen before reporting a failed task',
  { skip: process.platform !== 'darwin' },
  () => {
    const result = spawnSync(
      'python3',
      [
        '-c',
        'import pty, sys; pty.spawn(sys.argv[1:])',
        process.execPath,
        '--input-type=module',
        '-e',
        fixture,
      ],
      { env: { ...process.env, TERM: 'xterm-256color' }, encoding: 'utf8', timeout: 5000 },
    );
    assert.ifError(result.error);
    const output = result.stdout;
    assert.ok(output.includes('\x1b[?1049h'), output);
    for (const mode of [1000, 1002, 1003, 1006, 1015]) {
      assert.ok(!output.includes('\x1b[?' + mode + 'h'));
      assert.ok(output.lastIndexOf('\x1b[?' + mode + 'l') > output.indexOf('\x1b[?1049h'));
    }
    assert.ok(output.includes('\x1b[?1049l\x1b[?25h'));
    assert.ok(output.lastIndexOf('[Web] fixture') > output.indexOf('\x1b[?1049l'));
  },
);
