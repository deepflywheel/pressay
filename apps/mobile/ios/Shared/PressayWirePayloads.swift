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
    productMode: String? = nil
  ) -> [String: Any] {
    var body: [String: Any] = [
      "eventId": eventId,
      "serverRunId": serverRunId.map { $0 as Any } ?? NSNull(),
      "name": name,
      "mode": mode,
      "platform": "ios",
      "clientVersion": clientVersion,
    ]
    if let reason { body["reason"] = reason }
    if let dictationObservation { body["dictationObservation"] = dictationObservation }
    // The translation of “run the wire `mode`” remains a dictation. For product mode, additional parameters are required: events API and `productMode`.
    if let productMode { body["productMode"] = productMode }
    return body
  }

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
