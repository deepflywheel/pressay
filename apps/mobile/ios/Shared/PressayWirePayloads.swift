import Foundation

/**
 * The unique outbound JSON constructor for iOS keyboard extensions.
 *
 * The production URLRequest and XCTest golden playback call the same set of functions, avoiding the need to write custom samples that are decoupled from the actual serializer.
 */
enum PressayWirePayloads {
  static func runTerminal(
    eventId: String,
    name: String,
    clientVersion: String,
    mode: String,
    reason: String? = nil,
    serverRunId: String? = nil,
    dictationObservation: String? = nil,
    productMode: String? = nil,
    asrDiagnostics: [String: Any]? = nil,
    startKeyPressedAt: String? = nil
  ) -> [String: Any] {
    var body: [String: Any] = [
      "eventId": eventId,
      "serverRunId": serverRunId.map { $0 as Any } ?? NSNull(),
      "name": name,
      "mode": mode,
      "platform": "ios",
      "clientVersion": clientVersion,
    ]
    if let startKeyPressedAt { body["startKeyPressedAt"] = startKeyPressedAt }
    // App Group metadata may originate from an older host. Never forward arbitrary strings.
    if name == "run_failed" || name == "run_editable_failed" || name == "run_non_editable_failed" {
      body["reason"] = reason.flatMap { pressayRunFailureReasons.contains($0) ? $0 : nil } ?? "unknown"
    }
    if let dictationObservation { body["dictationObservation"] = dictationObservation }
    // The translation of “run the wire `mode`” remains a dictation. For product mode, additional parameters are required: events API and `productMode`.
    if let productMode { body["productMode"] = productMode }
    // Realtime / file ASR diagnostics of a run the host app executed, validated there against the contract and
    // handed over with the result metadata. Only the known envelope fields are copied: the wire body is strict.
    if let asrDiagnostics {
      for key in asrDiagnosticFields {
        if let value = asrDiagnostics[key] { body[key] = value }
      }
    }
    return body
  }

  /// `CLIENT_ASR_DIAGNOSTIC_FIELDS` of the events contract.
  static let asrDiagnosticFields = [
    "runDiagnostics",
    "realtimeAsrResult",
    "realtimeAsrFailureStep",
    "asrFinishWaitMs",
    "asrFinishResult",
    "fileAsrWaitMs",
    "fileAsrFailureStep",
    "fileAsrResult",
    "realtimeGrantWaitMs",
    "realtimeGrantAttempts",
  ]

  /**
   * Code judgment: writing text, creating a window snapshot, and ending the full text;
   * Keyboard extension cannot read the host application identity, without `application`.
   */
  static func dictionaryCandidates(
    requestId: String,
    insertedText: String,
    fullFieldBefore: String,
    fullFieldAfter: String
  ) -> [String: Any] {
    [
      "requestId": requestId,
      "insertedText": insertedText,
      "before": [
        "fullFieldContent": fullFieldBefore,
      ],
      "after": ["fullFieldContent": fullFieldAfter],
    ]
  }

}
