import { execFileSync } from 'node:child_process';
import { expect, inject, it } from 'vitest';

/**
 * Tier 3: `availableData` behavior of the Real Foundation – retains an NSData of 16 KB in size with each read.
 * The read thread doesn't empty the autorelease pool in turns, causing the pool to grow instead of decreasing (11 GB leaked in two days of 1.0.1 official version, filling the swap area).
 *
 * The usage of these files is limited to the memory and temporary directories within this process. They are placed at the Host layer solely because they require the use of swiftc and the actual Foundation libraries.
 * The probe reads each line of the command or data one by one. It writes the next line only after the current line has been consumed by the thread, ensuring that each line is triggered once `availableData`.
 * When leaking, the size increases by approximately 98 MB in 6000 lines. After emptying, the increment fluctuates around 0 (can be negative), and a maximum of 4 MB is still sufficient for differentiation.
 */
it('macOS 原生命令读取线程逐行读取时堆不随行数增长', () => {
  const report = execFileSync(inject('hostSwiftProbes').commandReader, [], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  expect(report).toMatch(/^lines=6000 growth_bytes=-?\d+ limit_bytes=4194304$/m);
}, 90_000);

it('macOS 主线程仍在归档剪贴板时读取线程收到取消，只阻止该次粘贴', () => {
  const report = execFileSync(inject('hostSwiftProbes').commandReader, ['--cancel'], {
    encoding: 'utf8',
    timeout: 30_000,
  });
  expect(report.trim()).toBe('cancelled-before-dispatch');
});
