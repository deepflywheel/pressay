import { Writable } from 'node:stream';

import { describe, expect, it } from 'vitest';

import { guardStdio } from '../../src/main/diagnostics/stdio-guard.js';

/** stdout after the parent process exits: Each write fails with EPIPE. */
function brokenPipe(): Writable {
  return new Writable({
    write(_chunk, _encoding, callback) {
      callback(Object.assign(new Error('write EPIPE'), { code: 'EPIPE' }));
    },
  });
}

describe('guardStdio', () => {
  it('断管写失败被吸收：不成为未捕获异常', async () => {
    const stdout = brokenPipe();
    guardStdio([stdout]);

    // The third-party library (the default logger of electron-updater) is left unchanged; when there is no listener, this will become Main without capturing any exceptions.
    stdout.write('Checking for update\n');
    await new Promise((resolve) => setImmediate(resolve));

    expect(stdout.errored).toMatchObject({ code: 'EPIPE' });
  });

  it('重复调用不叠加监听器', () => {
    const stderr = brokenPipe();
    guardStdio([stderr]);
    guardStdio([stderr]);

    expect(stderr.listenerCount('error')).toBe(1);
  });
});
