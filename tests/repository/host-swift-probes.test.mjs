import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { prepareSwiftProbes } from '../../apps/desktop/tests/host/macos/swift-probes.ts';

test('宿主 Swift 探针在交付断言前逐一编译并计时，收尾删除本轮产物', () => {
  const timings = [];
  const commands = [];
  let binaries;
  const cleanup = prepareSwiftProbes(
    {
      provide(key, value) {
        assert.equal(key, 'hostSwiftProbes');
        assert.equal(commands.length, 7);
        binaries = value;
      },
    },
    (args, timeout) => {
      assert.equal(args[0], 'swiftc');
      assert.equal(args.at(-2), '-o');
      assert.equal(timeout, args.includes('-O') ? 120_000 : 60_000);
      for (const input of args.slice(1, -2))
        if (input !== '-O') assert.ok(existsSync(input), input);
      writeFileSync(args.at(-1), 'compiled');
      commands.push(args);
    },
    (metric) => timings.push(metric),
  );
  try {
    assert.deepEqual(Object.keys(binaries).sort(), [
      'archive',
      'chord',
      'click',
      'clipboard',
      'commandReader',
      'fieldReader',
      'outputMute',
    ]);
    assert.ok(Object.values(binaries).every((file) => existsSync(file)));
    assert.deepEqual(
      timings.map(({ name }) => name),
      Object.keys(binaries),
    );
    assert.ok(
      timings.every(
        ({ phase, status, durationMs }) =>
          phase === 'compile' && status === 'passed' && durationMs >= 0,
      ),
    );
  } finally {
    cleanup();
  }
  assert.equal(existsSync(path.dirname(binaries.archive)), false);
});

test('宿主 Swift 编译超时立即阻断，记录失败阶段且不重试或运行行为断言', () => {
  const timings = [];
  let directory;
  assert.throws(
    () =>
      prepareSwiftProbes(
        { provide: () => assert.fail('failed compilation must not publish probes') },
        (args) => {
          directory = path.dirname(args.at(-1));
          if (args.at(-1).endsWith('archive')) throw new Error('ETIMEDOUT');
          writeFileSync(args.at(-1), 'compiled');
        },
        (metric) => timings.push(metric),
      ),
    /ETIMEDOUT/u,
  );
  assert.deepEqual(
    timings.map(({ name, status }) => [name, status]),
    [
      ['commandReader', 'passed'],
      ['fieldReader', 'passed'],
      ['outputMute', 'passed'],
      ['archive', 'failed'],
    ],
  );
  assert.equal(existsSync(directory), false);
});
