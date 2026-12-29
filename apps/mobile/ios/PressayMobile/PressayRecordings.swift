import Foundation
import React

private final class RecordingNoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) { completionHandler(nil) }
}

@objc(PressayRecordings)
final class PressayRecordings: NSObject {
  private static weak var live: PressayRecordings?
  override init() { super.init(); Self.live = self }
  static func cancelUploads() {
    guard let value = live else { return }
    value.lock.lock(); let tasks = Array(value.uploads.values); value.uploads.removeAll(); value.lock.unlock()
    for task in tasks { task.cancel() }
  }
  private let encodingQueue = DispatchQueue(label: "ai.pressay.live-opus", qos: .userInitiated)
  private var encoders: [String: (UnsafeMutableRawPointer, String)] = [:]
  @objc func openOpus() -> String? {
    encodingQueue.sync {
      guard let owner = binding(), let encoder = pressay_opus_open() else { return nil }
      let id = UUID().uuidString
      encoders[id] = (encoder, owner)
      return id
    }
  }
  private func opusPages(_ encoder: UnsafeMutableRawPointer) -> String? {
    var output = Data()
    var page: UnsafeMutablePointer<UInt8>?
    var length: Int32 = 0
    while true {
      let result = pressay_opus_page(encoder, &page, &length)
      guard result >= 0 else { return nil }
      if result == 0 { return output.base64EncodedString() }
      guard let page, length >= 0, output.count + Int(length) <= 131072 else { return nil }
      output.append(page, count: Int(length))
    }
  }
  @objc(writeOpus:base64:)
  func writeOpus(_ id: String, base64: String) -> String? {
    encodingQueue.sync {
      guard let (encoder, owner) = encoders[id], owner == binding(),
            let data = Data(base64Encoded: base64), !data.isEmpty, data.count <= 65536, data.count % 2 == 0 else { return nil }
      let result = data.withUnsafeBytes { bytes in
        pressay_opus_write(encoder, bytes.bindMemory(to: Int16.self).baseAddress, Int32(data.count / 2))
      }
      return result == 0 ? opusPages(encoder) : nil
    }
  }
  @objc func finishOpus(_ id: String) -> String? {
    encodingQueue.sync {
      guard let (encoder, owner) = encoders[id], owner == binding(), pressay_opus_finish(encoder) == 0 else { return nil }
      return opusPages(encoder)
    }
  }
  @objc func freeOpus(_ id: String) -> NSNumber {
    encodingQueue.sync {
      if let (encoder, _) = encoders.removeValue(forKey: id) { pressay_opus_free(encoder) }
      return true
    }
  }
  private let store = PressayRecordingStore.shared
  private let queue = DispatchQueue(label: "ai.pressay.recording-bridge", attributes: .concurrent)
  private let lock = NSLock()
  private var uploads: [String: URLSessionDataTask] = [:]
  private let noRedirect = RecordingNoRedirect()
  private lazy var retrySession: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.httpCookieStorage = nil
    configuration.timeoutIntervalForRequest = .greatestFiniteMagnitude
    configuration.timeoutIntervalForResource = .greatestFiniteMagnitude
    return URLSession(configuration: configuration, delegate: noRedirect, delegateQueue: nil)
  }()
  private lazy var session: URLSession = {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil; configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.timeoutIntervalForRequest = Double(PressaySpeechFallback.fileRequestTimeoutMs) / 1000
    configuration.timeoutIntervalForResource = configuration.timeoutIntervalForRequest
    return URLSession(configuration: configuration, delegate: noRedirect, delegateQueue: nil)
  }()
  // A retry on the shared React Native session can queue behind the very same stalled connection.
  // Each fallback gets its own session, with no cookies, cached responses or redirects.
  @objc(isolatedGrant:url:headers:body:timeoutMs:resolver:rejecter:)
  func isolatedGrant(_ id: String, url: String, headers: [String: String], body: String,
                     timeoutMs: NSNumber, resolve: @escaping RCTPromiseResolveBlock,
                     rejecter reject: @escaping RCTPromiseRejectBlock) {
    guard id.hasPrefix("grant:"), let endpoint = URL(string: url),
          ["/api/v1/speech/runs", "/api/v1/speech/files/grant"].contains(endpoint.path),
          timeoutMs.doubleValue > 0 else {
      reject("invalid_grant_request", "Invalid grant request", nil)
      return
    }
    let config = URLSessionConfiguration.ephemeral
    config.urlCache = nil
    config.httpCookieStorage = nil
    config.urlCredentialStorage = nil
    config.timeoutIntervalForResource = timeoutMs.doubleValue / 1000
    let isolated = URLSession(configuration: config, delegate: noRedirect, delegateQueue: nil)
    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.allHTTPHeaderFields = headers
    request.httpBody = Data(body.utf8)
    let task = isolated.dataTask(with: request) { data, response, error in
      defer { isolated.finishTasksAndInvalidate() }
      self.lock.lock()
      self.uploads.removeValue(forKey: id)
      self.lock.unlock()
      if (error as? URLError)?.code == .timedOut {
        resolve(["timedOut": true])
        return
      }
      guard error == nil, let http = response as? HTTPURLResponse,
            let fields = try? self.json(http.allHeaderFields) else {
        reject("grant_transport", "Grant request unavailable", nil)
        return
      }
      resolve(["status": http.statusCode, "headers": fields,
               "body": String(decoding: data ?? Data(), as: UTF8.self)])
    }
    lock.lock()
    uploads[id] = task
    lock.unlock()
    task.resume()
  }

  @objc static func requiresMainQueueSetup() -> Bool { false }
  private func binding() -> String? {
    guard let auth = PressayStore.auth(), let owner = auth["userId"] as? String,
          let token = (auth["session"] as? [String: Any])?["accessToken"] as? String else { return nil }
    return owner + "\n" + token
  }
  private func json(_ value: Any) throws -> String { String(data: try JSONSerialization.data(withJSONObject: value), encoding: .utf8)! }
  private func perform(_ resolve: @escaping RCTPromiseResolveBlock, _ reject: @escaping RCTPromiseRejectBlock, work: @escaping () throws -> Any?) {
    let captured = binding()
    queue.async {
      do {
        guard captured == self.binding() else { throw NSError(domain: "RecordingOwner", code: 1) }
        let result = try work()
        guard captured == self.binding() else { throw NSError(domain: "RecordingOwner", code: 1) }
        resolve(result)
      } catch { reject("recording_unavailable", "Recording unavailable", nil) }
    }
  }
  @objc(begin:mode:token:resolver:rejecter:)
  func begin(_ id: String, mode: String, token: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) { perform(resolve, reject) { try self.store.begin(id, mode: mode, expectedToken: token) } }
  @objc(beginTransient:mode:token:resolver:rejecter:)
  func beginTransient(_ id: String, mode: String, token: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    perform(resolve, reject) { try self.store.begin(id, mode: mode, expectedToken: token, allowTransient: true) }
  }
  @objc(discardTransient:resolver:rejecter:)
  func discardTransient(_ id: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    perform(resolve, reject) { self.store.discardTransient(id); return nil }
  }
  @objc(seal:complete:resolver:rejecter:)
  func seal(_ id: String, complete: Bool, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) { perform(resolve, reject) { if let value = try self.store.seal(id, complete: complete) { return try self.json(value) }; return nil } }
  @objc(list:rejecter:)
  func list(resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) { perform(resolve, reject) { try self.json(self.store.list()) } }
  @objc(update:json:token:resolver:rejecter:)
  func update(_ id: String, json: String, token: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) { perform(resolve, reject) {
    guard self.binding()?.hasSuffix("\n" + token) == true else { throw NSError(domain: "RecordingOwner", code: 1) }
    guard let data = json.data(using: .utf8), let patch = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw NSError(domain: "RecordingPatch", code: 1) }
    return try self.json(self.store.update(id, patch: patch))
  } }
  @objc(remove:resolver:rejecter:)
  func remove(_ id: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) { perform(resolve, reject) { self.cancelTask(id); self.cancelTask(Self.feedbackKey(id)); try self.store.remove(id); return nil } }
  private func cancelTask(_ id: String) { lock.lock(); let task = uploads.removeValue(forKey: id); lock.unlock(); task?.cancel() }
  @objc(cancel:resolver:rejecter:)
  func cancel(_ id: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) { cancelTask(id); resolve(nil) }
  @objc(upload:grant:terms:hints:token:resolver:rejecter:)
  func upload(_ id: String, grant: String, terms: String, hints: String, token: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    let captured = binding()
    queue.async {
      do {
        guard captured?.hasSuffix("\n" + token) == true, captured == self.binding(),
              let data = grant.data(using: .utf8), let value = try JSONSerialization.jsonObject(with: data) as? [String: Any],
              value["provider"] as? String == "elevenlabs", value["model"] as? String == "scribe_v2", value["region"] as? String == "us",
              let secret = value["credentialSecret"] as? String else { throw NSError(domain: "RecordingGrant", code: 1) }
        let audio = try self.store.transcriptionAudio(id)
        let boundary = UUID().uuidString
        var body = Data()
        func append(_ name: String, _ value: String) {
          body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"\(name)\"\r\n\r\n\(value)\r\n".utf8))
        }
        append("model_id", "scribe_v2"); append("webhook", "false"); append("diarize", "false")
        append("tag_audio_events", "false"); append("timestamps_granularity", "none")
        let languages = Set(((try? JSONSerialization.jsonObject(with: Data(hints.utf8))) as? [String] ?? []).map { $0.lowercased().components(separatedBy: "-")[0] })
        if languages.count == 1, let language = languages.first, language.range(of: "^[a-z]{2,3}$", options: .regularExpression) != nil { append("language_code", language) }
        let words = (try? JSONSerialization.jsonObject(with: Data(terms.utf8))) as? [String] ?? []
        for word in Array(Set(words)).prefix(100) where !word.isEmpty && word.count < 50 && !word.contains("\r") && !word.contains("\n") { append("keyterms", word) }
        body.append(Data("--\(boundary)\r\nContent-Disposition: form-data; name=\"file\"; filename=\"recording.ogg\"\r\nContent-Type: audio/ogg\r\n\r\n".utf8))
        body.append(audio); body.append(Data("\r\n--\(boundary)--\r\n".utf8))
        var url = URLComponents(string: "https://api.elevenlabs.io/v1/speech-to-text")!
        url.queryItems = [URLQueryItem(name: "token", value: secret)]
        var request = URLRequest(url: url.url!); request.httpMethod = "POST"; request.httpBody = body
        request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        guard captured == self.binding() else { throw NSError(domain: "RecordingOwner", code: 1) }
        let transport = value["manualRetry"] as? Bool == true ? self.retrySession : self.session
        let task = transport.dataTask(with: request) { data, response, error in
          self.lock.lock(); self.uploads.removeValue(forKey: id); self.lock.unlock()
          guard captured == self.binding() else { reject("recording_unavailable", "Recording owner unavailable", nil); return }
          if let failure = error as? URLError {
            let category: String
            switch failure.code {
            case .timedOut: category = "timeout"
            case .cannotFindHost, .dnsLookupFailed: category = "dns"
            case .cannotConnectToHost: category = "connect"
            case .notConnectedToInternet, .networkConnectionLost: category = "offline"
            case .secureConnectionFailed, .serverCertificateUntrusted, .serverCertificateHasBadDate, .serverCertificateHasUnknownRoot: category = "tls"
            case .cancelled: category = "cancelled"
            default: category = "unknown"
            }
            reject("file_"+category, "File transcription unavailable", nil); return
          }
          guard error == nil, let response = response as? HTTPURLResponse else { reject("file_unknown", "File transcription result unknown", nil); return }
          guard response.statusCode == 200 else {
            reject("file_http_"+String(response.statusCode), "File transcription unavailable", nil); return
          }
          guard let data, let result = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let text = result["text"] as? String else { reject("file_invalid_response", "File transcription result unknown", nil); return }
          resolve(text)
        }
        self.lock.lock()
        guard self.uploads[id] == nil else { self.lock.unlock(); throw NSError(domain: "RecordingBusy", code: 1) }
        self.uploads[id] = task; self.lock.unlock(); task.resume()
      } catch { reject("recording_unavailable", "Recording unavailable", nil) }
    }
  }
  /// Feedback includes one recording and one file identification, each occupying one upload slot in transit; when the account changes, `cancelUploads` is also cancelled.
  private static func feedbackKey(_ id: String) -> String { "feedback:" + id }
  /// Number of bytes of feedback attached with recording; file path must not exceed the native boundary.
  @objc(audioBytes:resolver:rejecter:)
  func audioBytes(_ id: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) { perform(resolve, reject) {
    return try self.store.feedbackAudio(id).count
  } }
  /// Put `audio.ogg` to the one-time address issued by the server: Only accepts https, `Content-Type` fixed audio/ogg.
  /// `Content-Length` The byte count must be equal to what is stated based on the file size; no Authorization, no redirection, and the address and response body are not logged.
  @objc(uploadFeedback:url:bytes:token:resolver:rejecter:)
  func uploadFeedback(_ id: String, url: String, bytes: NSNumber, token: String, resolve: @escaping RCTPromiseResolveBlock, reject: @escaping RCTPromiseRejectBlock) {
    let captured = binding()
    let key = Self.feedbackKey(id)
    queue.async {
      do {
        guard captured?.hasSuffix("\n" + token) == true, captured == self.binding(),
              let target = URL(string: url), target.scheme == "https", target.host?.isEmpty == false else { throw NSError(domain: "RecordingFeedback", code: 1) }
        let data = try self.store.feedbackAudio(id)
        guard data.count == bytes.intValue else { throw NSError(domain: "RecordingFeedback", code: 2) }
        var request = URLRequest(url: target); request.httpMethod = "PUT"
        request.setValue("audio/ogg", forHTTPHeaderField: "Content-Type")
        guard captured == self.binding() else { throw NSError(domain: "RecordingOwner", code: 1) }
        let task = self.session.uploadTask(with: request, from: data) { _, response, error in
          self.lock.lock(); self.uploads.removeValue(forKey: key); self.lock.unlock()
          guard captured == self.binding(), error == nil, let response = response as? HTTPURLResponse, (200 ..< 300).contains(response.statusCode) else {
            reject("recording_unavailable", "Recording unavailable", nil); return
          }
          resolve(nil)
        }
        self.lock.lock()
        guard self.uploads[key] == nil else { self.lock.unlock(); throw NSError(domain: "RecordingBusy", code: 1) }
        self.uploads[key] = task; self.lock.unlock(); task.resume()
      } catch { reject("recording_unavailable", "Recording unavailable", nil) }
    }
  }
  deinit {
    for (encoder, _) in encoders.values { pressay_opus_free(encoder) }
    session.invalidateAndCancel(); store.invalidate()
  }
}
