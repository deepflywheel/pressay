import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// Exercise the CLI in an isolated worktree fixture. No actual device or signing profile.
test('Harmony commands pin the target, reject failed installs and collect only fresh evidence', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pressay-harmony-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cli = path.join(dir, 'apps/mobile/scripts/harmony.mjs');
  fs.mkdirSync(path.dirname(cli), { recursive: true });
  fs.copyFileSync(path.resolve(import.meta.dirname, '../../apps/mobile/scripts/harmony.mjs'), cli);
  const hdc = path.join(dir, 'sdk/default/openharmony/toolchains/hdc');
  fs.mkdirSync(path.dirname(hdc), { recursive: true });
  fs.writeFileSync(
    hdc,
    `#!/bin/sh
if [ "$1 $2" = "list targets" ]; then echo "127.0.0.1:14540"; exit; fi
[ "$1 $2" = "-t 127.0.0.1:14540" ] || exit 2
shift 2
case "$1 $2" in
 "install -r") echo "[Fail] install rejected";;
 "fport ls") if test -f "$HOME/reverse"; then cat "$HOME/reverse"; fi;;
 "rport tcp:10040") echo "127.0.0.1:14540 tcp:10040 $3 [Reverse]" > "$HOME/reverse";;
 "shell param") echo true;;
 "shell aa") case "$3" in
 dump) echo "AbilityRecord ID #1 bundle name [com.deepflywheel.pressay] main name [EntryAbility] state #FOREGROUND";;
 attach|detach) echo "$3 app debug successfully.";;
 *) echo "start ability successfully";;
 esac;;
 "shell pidof") echo 123;;
 "shell hilog") echo "test log";;
 "shell uitest"|"shell rm") exit 0;;
 "file recv") case "$3" in
 *.png) cp "$ICON" "$4";;
 *.json) echo '{"attributes":{"text":"Pressay"}}' > "$4";;
 esac;;
 *) exit 3;;
esac
`,
    { mode: 0o700 },
  );
  const invoke = (action) =>
    spawnSync(process.execPath, [cli, action], {
      encoding: 'utf8',
      env: {
        ...process.env,
        HOME: dir,
        DEVECO_HOME: dir,
        DEVECO_SDK_HOME: path.join(dir, 'sdk'),
        PRESSAY_HDC_PORT: '14540',
        PRESSAY_EXPECT_TEXT: 'Pressay',
        ICON: path.resolve(
          import.meta.dirname,
          '../../apps/mobile/harmony/entry/src/main/resources/base/media/startIcon.png',
        ),
      },
    });
  assert.match(invoke('doctor').stderr, /Missing: .*emulator\/Emulator/);
  assert.match(invoke('install').stderr, /Install not confirmed/);
  const reverse = path.join(dir, 'reverse');
  fs.writeFileSync(reverse, '127.0.0.1:14540 tcp:10040 tcp:9999 [Reverse]');
  assert.match(invoke('start').stderr, /already forwarded elsewhere/);
  fs.unlinkSync(reverse);
  const lock = path.join(dir, '.pressay-hdc-14540.lock');
  fs.mkdirSync(lock);
  assert.match(invoke('start').stderr, /EEXIST/);
  fs.rmdirSync(lock);
  assert.equal(invoke('debug').status, 0);
  assert.equal(invoke('detach').status, 0);
  const result = invoke(process.platform === 'darwin' ? 'test' : 'screenshot');
  assert.equal(result.status, 0, result.stderr);
  const evidence = result.stdout.match(/Evidence: (.+)/)[1];
  assert.ok(fs.statSync(path.join(evidence, 'screen.png')).size > 1000);
  if (process.platform === 'darwin')
    assert.equal(fs.readFileSync(path.join(evidence, 'hilog.txt'), 'utf8'), 'test log');
  assert.equal(fs.existsSync(lock), false);
});
