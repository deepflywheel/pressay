import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, it } from 'vitest';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');

/**
 * Tier 3: `availableData` behavior of the Real Foundation – retains an NSData of 16 KB in size with each read.
 * The read thread doesn't empty the autorelease pool in turns, causing the pool to grow instead of decreasing (11 GB leaked in two days of 1.0.1 official version, filling the swap area).
 *
 * The usage of these files is limited to the memory and temporary directories within this process. They are placed at the Host layer solely because they require the use of swiftc and the actual Foundation libraries.
 * The probe reads each line of the command or data one by one. It writes the next line only after the current line has been consumed by the thread, ensuring that each line is triggered once `availableData`.
 * When leaking, the size increases by approximately 98 MB in 6000 lines. After emptying, the increment fluctuates around 0 (can be negative), and a maximum of 4 MB is still sufficient for differentiation.
 */
it('macOS 原生命令读取线程逐行读取时堆不随行数增长', () => {
  const temporary = mkdtempSync(path.join(tmpdir(), 'pressay-command-reader-swift-'));
  try {
    const main = path.join(temporary, 'main.swift');
    writeFileSync(
      main,
      `
import Foundation

let pipe = Pipe()
let warmup = 100
let lines = 6000
let payload = Data("{\\"id\\":\\"1\\",\\"cmd\\":\\"ping\\"}\\n".utf8)
let consumed = DispatchSemaphore(value: 0)
let finished = DispatchSemaphore(value: 0)
final class Counter { var value = 0 }
let seen = Counter()

Thread.detachNewThread {
  CommandReader.run(pipe.fileHandleForReading) { line in
    precondition(line == payload.dropLast(), "读到的行与写入不一致")
    seen.value += 1
    consumed.signal()
  }
  finished.signal()
}

func feed(_ count: Int) {
  for _ in 0..<count {
    pipe.fileHandleForWriting.write(payload)
    consumed.wait()
  }
}

feed(warmup)
let before = mstats().bytes_used
feed(lines)
let after = mstats().bytes_used
try! pipe.fileHandleForWriting.close()
finished.wait()
precondition(seen.value == warmup + lines, "行数不符：\\(seen.value)")

let growth = after - before
let limit = 4 * 1024 * 1024
print("lines=\\(lines) growth_bytes=\\(growth) limit_bytes=\\(limit)")
if growth >= limit {
  FileHandle.standardError.write(Data("读 \\(lines) 行后堆增长 \\(growth) 字节，超过 \\(limit) 字节上限\\n".utf8))
  exit(1)
}
`,
      { flush: true },
    );
    // The nanosecond timestamps of VirtioFS will change after writing; immutable source code is generated to save the files in full seconds, maintaining checks for changes in Swift input.
    const timestamp = Math.floor(Date.now() / 1000);
    utimesSync(main, timestamp, timestamp);
    const sources = path.join(appRoot, 'native/mac-helper/Sources');
    const executable = path.join(temporary, 'probe');
    execFileSync(
      'xcrun',
      ['swiftc', path.join(sources, 'CommandReader.swift'), main, '-o', executable],
      { timeout: 60_000 },
    );
    const report = execFileSync(executable, [], { encoding: 'utf8', timeout: 30_000 });

    expect(report).toMatch(/^lines=6000 growth_bytes=-?\d+ limit_bytes=4194304$/m);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}, 90_000);
