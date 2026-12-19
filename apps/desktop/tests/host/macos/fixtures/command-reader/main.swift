import Foundation

let pipe = Pipe()
let warmup = 100
let lines = 6000
let payload = Data("{\"id\":\"1\",\"cmd\":\"ping\"}\n".utf8)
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
  for _ in 0 ..< count {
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
precondition(seen.value == warmup + lines, "行数不符：\(seen.value)")

let growth = after - before
let limit = 4 * 1024 * 1024
print("lines=\(lines) growth_bytes=\(growth) limit_bytes=\(limit)")
if growth >= limit {
  FileHandle.standardError.write(Data("读 \(lines) 行后堆增长 \(growth) 字节，超过 \(limit) 字节上限\n".utf8))
  exit(1)
}
