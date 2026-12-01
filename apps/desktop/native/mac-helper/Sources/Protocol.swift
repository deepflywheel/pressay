import Foundation

/// Line protocol between the Helper and the main process of Electron.
///
/// stdin receives JSON commands line by line, stdout returns JSON events line by line. Choose a separate process instead of an N-API plugin.
/// Because keyboard monitoring requires its own CFRunLoop, and both CGEventTap and AX calls may be affected.
/// The target application is suspended; it runs in a separate process. In the worst case, only the helper process is restarted, and the main process remains unaffected.
enum HelperProtocol {
  /// Events must be written in a serial order; otherwise, multi-threading callbacks may interleave two lines of JSON on the same line.
  private static let writeQueue = DispatchQueue(label: "ai.pressay.helper.stdout")

  static func emit(_ payload: [String: Any]) {
    writeQueue.async {
      guard let data = try? JSONSerialization.data(withJSONObject: payload, options: []) else { return }
      FileHandle.standardOutput.write(data)
      FileHandle.standardOutput.write(Data([0x0A]))
    }
  }

  static func emitResult(id: String, data: [String: Any]) {
    emit(["type": "result", "id": id, "ok": true, "data": data])
  }

  static func emitFailure(id: String, message: String) {
    emit(["type": "result", "id": id, "ok": false, "error": message])
  }

  static func log(_ message: String) {
    emit(["type": "log", "message": message])
  }
}
