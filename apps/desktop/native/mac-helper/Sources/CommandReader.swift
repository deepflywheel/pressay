import Foundation

/// Read the main process command line by line.
///
/// stdin must be read in a background thread: AppKit's events and timers are all tied to the main RunLoop.
/// This thread drives its own loop, without a RunLoop to empty the autorelease pool for it; the thread-level pool is only emptied when the thread exits.
/// And `availableData` keeps a buffer of NSData of a page size (16 KB) each time it reads—instead of emptying it round-robin-style.
/// The helper ran at a rate of several commands per second for two days, resulting in a total of over ten GB of data.
enum CommandReader {
  /// Block read `handle` until the other end closes; call `onLine` every time a line is filled (excluding line breaks, skipping empty lines).
  static func run(_ handle: FileHandle, onLine: (Data) -> Void) {
    var buffer = Data()
    while true {
      let closed = autoreleasepool { () -> Bool in
        let chunk = handle.availableData
        if chunk.isEmpty { return true }  // Client exits, helper closes the stall
        buffer.append(chunk)

        while let newlineIndex = buffer.firstIndex(of: 0x0A) {
          let line = buffer.subdata(in: buffer.startIndex ..< newlineIndex)
          buffer.removeSubrange(buffer.startIndex ... newlineIndex)
          guard !line.isEmpty else { continue }
          onLine(line)
        }
        return false
      }
      if closed { break }
    }
  }
}
