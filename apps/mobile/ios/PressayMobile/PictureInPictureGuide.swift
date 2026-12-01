import AVFoundation
import AVKit
import CoreMedia
import UIKit
import os

/// Only audible in Debug package: Why doesn't the real device troubleshooting window appear?
private func guideLog(_ line: String) {
  #if DEBUG || PRESSAY_TRACE
    os_log("%{public}@", line)
  #endif
}

/**
 * Script for setting guidelines: The JS code for the host app is formatted according to the interface language, and then the entire file is handed over to the native code.
 * The native part is only responsible for drawing each frame. A script consists of several screens, and each screen is a page in the "Settings" section: title, a few lines of text, and one line highlighting the points of this step.
 */
struct PictureInPictureGuideScript: Equatable {
  enum Control: String {
    /// Switch from off to on: This step is to turn it on.
    case toggle
    case toggleOn
    case toggleOff
    /// Enter the next page line.
    case chevron
    /// One item in the radio list that must be selected.
    case check
    case none
  }

  struct Row: Equatable {
    let label: String
    let control: Control
    let target: Bool
  }

  struct Scene: Equatable {
    let title: String
    let caption: String
    let rows: [Row]
  }

  let dark: Bool
  let scenes: [Scene]

  /// Screen dwell time; full loop playback.
  static let sceneSeconds: TimeInterval = 2.6
  static let maxScenes = 4
  static let maxRows = 4

  var cycleSeconds: TimeInterval { Double(scenes.count) * Self.sceneSeconds }

  /**
   * If the parsing fails, there is no output, or there is not exactly one target line on any screen, it will return nil.
   * If the guide cannot be drawn, the in-game overlay will not be displayed. The caller can still open the settings as usual.
   */
  static func parse(_ json: String) -> PictureInPictureGuideScript? {
    guard let data = json.data(using: .utf8),
          let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
          let rawScenes = object["scenes"] as? [[String: Any]],
          !rawScenes.isEmpty, rawScenes.count <= maxScenes else { return nil }
    var scenes: [Scene] = []
    for raw in rawScenes {
      guard let title = raw["title"] as? String,
            let caption = raw["caption"] as? String, !caption.isEmpty,
            let rawRows = raw["rows"] as? [[String: Any]],
            !rawRows.isEmpty, rawRows.count <= maxRows else { return nil }
      var rows: [Row] = []
      for rawRow in rawRows {
        guard let label = rawRow["label"] as? String, !label.isEmpty,
              let control = (rawRow["control"] as? String).flatMap(Control.init(rawValue:)) else { return nil }
        rows.append(Row(label: label, control: control, target: rawRow["target"] as? Bool == true))
      }
      guard rows.filter(\.target).count == 1 else { return nil }
      scenes.append(Scene(title: title, caption: caption, rows: rows))
    }
    return PictureInPictureGuideScript(dark: object["dark"] as? Bool == true, scenes: scenes)
  }

  /// At which screen the code lands at a certain moment within the loop, and which part of the screen is reached (0…1).
  func position(at elapsed: TimeInterval) -> (scene: Int, progress: Double) {
    guard !scenes.isEmpty else { return (0, 0) }
    let cycle = cycleSeconds
    let time = elapsed.truncatingRemainder(dividingBy: cycle)
    let index = min(scenes.count - 1, Int(time / Self.sceneSeconds))
    return (index, (time - Double(index) * Self.sceneSeconds) / Self.sceneSeconds)
  }
}

/**
 * Visible setting guide picture-in-picture.
 *
 * When the user clicks the permission page button to go to "Settings," the host app first displays this split-view on the frontend, and then opens the settings page:
 * The small window loops to display the line number above the settings, and retracts when returning to Pressay.
 * Use only the public AVKit interface; mutually exclusive with PictureInPictureStandby, prioritized by PressayMobileRuntime.
 *
 * The "Video Playback" format of the Small Window System: The guide consists of a looped step-by-step demonstration, allowing users to pause to review a specific step.
 * It is also possible to skip between steps using fast forward and rewind functions; both pause and step skipping are recorded here, and the screen is drawn frame by frame using code.
 */
final class PictureInPictureGuide: NSObject {
  /// Screen pixel size: 3:2, the system scales to a smaller window proportionally based on the maximum width.
  static let frameWidth = 720
  static let frameHeight = 480
  private static let framesPerSecond: TimeInterval = 12
  /// Don't wait if you can't get up: The user clicks the button, and the settings must open quickly.
  static let startLimitSeconds: TimeInterval = 1.5
  /// Just cleared the upper limit during audio capture: the system takes a while to capture a small window.
  static let startLimitAfterCarrierSeconds: TimeInterval = 3
  /// After the setting is enabled, it specifies the time for the system to automatically display a small window when exiting the foreground. If it doesn't appear by the specified time, the entire window will be removed.
  static let handoffLimitSeconds: TimeInterval = 2.5
  /// Upper limit when the user stays in the settings area without returning, will be collected automatically at the specified time.
  static let lifetimeSeconds: TimeInterval = 180

  private var script: PictureInPictureGuideScript?
  private var displayLayer: AVSampleBufferDisplayLayer?
  private var controller: AVPictureInPictureController?
  private var hostView: UIView?
  /// The moment the loop pauses; nil means it is playing.
  private var pausedAt: TimeInterval?
  private var frameTimer: Timer?
  private var possibleObservation: NSKeyValueObservation?
  private var pendingStart: ((Bool) -> Void)?
  private var startedAt = Date()
  private var lifetime: DispatchWorkItem?
  /// Category before borrowing audio session; return as it was when put away. nil means not borrowed.
  private var borrowedFrom: (category: AVAudioSession.Category, mode: AVAudioSession.Mode, options: AVAudioSession.CategoryOptions)?

  var isActive: Bool { controller?.isPictureInPictureActive == true }
  /// Established or active: Do not rush to grab during this time.
  var isRunning: Bool { controller != nil }

  /// Must be called in the foreground, on the main thread; `completion` is called back exactly once, true means the small window has been taken over by the system.
  /// When false, the controller retains the state: the caller will then open the settings, and the system may automatically display a small window at the moment of leaving the foreground (valid within `handoffLimitSeconds`).
  func start(
    script: PictureInPictureGuideScript,
    borrowsAudioSession: Bool,
    startLimit: TimeInterval = PictureInPictureGuide.startLimitSeconds,
    completion: @escaping (Bool) -> Void
  ) {
    dispatchPrecondition(condition: .onQueue(.main))
    stop()
    if borrowsAudioSession {
      // The system only allows the feature of picture-in-picture during audio conversations. The small window shows the actual video without sound, and it mixes with the audio from other apps without interrupting anyone.
      let session = AVAudioSession.sharedInstance()
      borrowedFrom = (session.category, session.mode, session.categoryOptions)
      try? session.setCategory(.playback, mode: .moviePlayback, options: [.mixWithOthers])
    }
    guard AVPictureInPictureController.isPictureInPictureSupported(),
          UIApplication.shared.applicationState == .active,
          let rootView = presentedRootView(), rootView.window != nil else {
      completion(false)
      return
    }
    self.script = script
    startedAt = Date()
    pendingStart = completion

    pausedAt = nil
    let displayLayer = AVSampleBufferDisplayLayer()
    self.displayLayer = displayLayer
    // The source view must be attached to a visible window and have a first frame before the split view is allowed. It has only a small size and is fully transparent, so the user cannot see it.
    let view = UIView(frame: CGRect(x: 0, y: rootView.bounds.maxY - 2, width: 3, height: 2))
    view.alpha = 0.01
    view.isUserInteractionEnabled = false
    view.clipsToBounds = true
    displayLayer.frame = view.bounds
    displayLayer.videoGravity = .resizeAspect
    view.layer.addSublayer(displayLayer)
    rootView.addSubview(view)
    hostView = view
    enqueueFrame()

    let controller = AVPictureInPictureController(contentSource: .init(
      sampleBufferDisplayLayer: displayLayer,
      playbackDelegate: self
    ))
    controller.delegate = self
    // Keep the fast forward and rewind functions: their meaning here is "previous step / next step".
    controller.requiresLinearPlayback = false
    controller.canStartPictureInPictureAutomaticallyFromInline = true
    self.controller = controller

    possibleObservation = controller.observe(\.isPictureInPicturePossible, options: [.initial, .new]) { [weak self] _, _ in
      DispatchQueue.main.async { self?.attemptStart() }
    }
    let timer = Timer(timeInterval: 1 / Self.framesPerSecond, repeats: true) { [weak self] _ in
      self?.enqueueFrame()
      self?.attemptStart()
    }
    frameTimer = timer
    RunLoop.main.add(timer, forMode: .common)

    DispatchQueue.main.asyncAfter(deadline: .now() + startLimit) { [weak self] in
      guard let self, self.pendingStart != nil else { return }
      // Front end has not started: First allow it to set up, then give the system a short time to automatically start when leaving the front end; only if it still hasn't started should the entire setup be removed.
      // Avoid leaving a small window that only appears after a long time.
      self.finishStart(false)
      DispatchQueue.main.asyncAfter(deadline: .now() + Self.handoffLimitSeconds) { [weak self] in
        guard let self, self.controller != nil, !self.isActive else { return }
        self.stop()
      }
    }
    let lifetime = DispatchWorkItem { [weak self] in self?.stop() }
    self.lifetime = lifetime
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.lifetimeSeconds, execute: lifetime)
  }

  func stop() {
    dispatchPrecondition(condition: .onQueue(.main))
    if controller != nil { guideLog("PressayStandby: settings guide stop active=\(isActive)") }
    lastPossible = nil
    lifetime?.cancel()
    lifetime = nil
    frameTimer?.invalidate()
    frameTimer = nil
    possibleObservation?.invalidate()
    possibleObservation = nil
    if controller?.isPictureInPictureActive == true { controller?.stopPictureInPicture() }
    controller?.delegate = nil
    controller = nil
    displayLayer?.flushAndRemoveImage()
    displayLayer = nil
    pausedAt = nil
    hostView?.removeFromSuperview()
    hostView = nil
    script = nil
    if let borrowed = borrowedFrom {
      borrowedFrom = nil
      try? AVAudioSession.sharedInstance().setCategory(borrowed.category, mode: borrowed.mode, options: borrowed.options)
    }
    finishStart(false)
  }

  private func finishStart(_ active: Bool) {
    let completion = pendingStart
    pendingStart = nil
    completion?(active)
  }

  private var lastPossible: Bool?

  private func attemptStart() {
    if let controller, lastPossible != controller.isPictureInPicturePossible {
      lastPossible = controller.isPictureInPicturePossible
      guideLog("PressayStandby: settings guide possible=\(controller.isPictureInPicturePossible)")
    }
    guard let controller, !controller.isPictureInPictureActive,
          UIApplication.shared.applicationState == .active,
          controller.isPictureInPicturePossible else { return }
    controller.startPictureInPicture()
  }

  private func enqueueFrame() {
    guard let displayLayer, let script else { return }
    if displayLayer.status == .failed { displayLayer.flush() }
    let image = PictureInPictureGuideRenderer.image(script: script, elapsed: elapsed)
    guard let sample = Self.sampleBuffer(from: image) else { return }
    displayLayer.enqueue(sample)
  }

  /// Demonstrate at which point of the loop: pause and stop.
  private var elapsed: TimeInterval { pausedAt ?? Date().timeIntervalSince(startedAt) }

  private func setPaused(_ paused: Bool) {
    if paused {
      if pausedAt == nil { pausedAt = elapsed }
    } else if let at = pausedAt {
      startedAt = Date().addingTimeInterval(-at)
      pausedAt = nil
    }
    enqueueFrame()
    controller?.invalidatePlaybackState()
  }

  /// Jump to the beginning of the previous or next step; pause and continue at the current step.
  private func step(forward: Bool) {
    guard let script, !script.scenes.isEmpty else { return }
    let count = script.scenes.count
    let current = script.position(at: elapsed).scene
    let next = ((current + (forward ? 1 : -1)) % count + count) % count
    // The pause timing falls on the screen after this step is "pressed": what is shown is the result after this step is completed.
    let offset = pausedAt == nil ? 0 : PictureInPictureGuideScript.sceneSeconds * 0.7
    let at = Double(next) * PictureInPictureGuideScript.sceneSeconds + offset
    if pausedAt != nil { pausedAt = at } else { startedAt = Date().addingTimeInterval(-at) }
    enqueueFrame()
  }

  private func presentedRootView() -> UIView? {
    let scene = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .first { $0.activationState == .foregroundActive }
    return scene?.windows.first(where: \.isKeyWindow)?.rootViewController?.view
  }

  private static func sampleBuffer(from image: UIImage) -> CMSampleBuffer? {
    guard let cgImage = image.cgImage else { return nil }
    let attributes: [CFString: Any] = [
      kCVPixelBufferCGImageCompatibilityKey: true,
      kCVPixelBufferCGBitmapContextCompatibilityKey: true,
      kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
    ]
    var pixelBuffer: CVPixelBuffer?
    guard CVPixelBufferCreate(
      kCFAllocatorDefault, frameWidth, frameHeight, kCVPixelFormatType_32BGRA, attributes as CFDictionary, &pixelBuffer
    ) == kCVReturnSuccess, let pixelBuffer else { return nil }
    CVPixelBufferLockBaseAddress(pixelBuffer, [])
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }
    guard let base = CVPixelBufferGetBaseAddress(pixelBuffer),
          let context = CGContext(
            data: base,
            width: frameWidth,
            height: frameHeight,
            bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(pixelBuffer),
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue | CGBitmapInfo.byteOrder32Little.rawValue
          ) else { return nil }
    // The image is first drawn on the UIKit canvas and then written to the entire screen: writing text directly onto the unrotated pixel buffer will result in an mirrored image (carrying the same lesson).
    context.draw(cgImage, in: CGRect(x: 0, y: 0, width: frameWidth, height: frameHeight))

    var format: CMVideoFormatDescription?
    guard CMVideoFormatDescriptionCreateForImageBuffer(
      allocator: kCFAllocatorDefault, imageBuffer: pixelBuffer, formatDescriptionOut: &format
    ) == noErr, let format else { return nil }
    var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: .invalid, decodeTimeStamp: .invalid)
    var sample: CMSampleBuffer?
    guard CMSampleBufferCreateReadyWithImageBuffer(
      allocator: kCFAllocatorDefault,
      imageBuffer: pixelBuffer,
      formatDescription: format,
      sampleTiming: &timing,
      sampleBufferOut: &sample
    ) == noErr, let sample else { return nil }
    if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true) {
      let dictionary = unsafeBitCast(CFArrayGetValueAtIndex(attachments, 0), to: CFMutableDictionary.self)
      CFDictionarySetValue(
        dictionary,
        Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
        Unmanaged.passUnretained(kCFBooleanTrue).toOpaque()
      )
    }
    return sample
  }
}

extension PictureInPictureGuide: AVPictureInPictureControllerDelegate {
  func pictureInPictureControllerDidStartPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
    guideLog("PressayStandby: settings guide started")
    finishStart(true)
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    failedToStartPictureInPictureWithError error: Error
  ) {
    guideLog("PressayStandby: settings guide failed \(error.localizedDescription)")
  }

  func pictureInPictureControllerDidStopPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
    guideLog("PressayStandby: settings guide stopped by system or user")
    // User closes the window by themselves, or the system takes it back: completely dismantled.
    guard pictureInPictureController === controller else { return }
    stop()
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void
  ) {
    completionHandler(true)
  }
}

extension PictureInPictureGuide: AVPictureInPictureSampleBufferPlaybackDelegate {
  func pictureInPictureController(_ pictureInPictureController: AVPictureInPictureController, setPlaying playing: Bool) {
    setPaused(!playing)
  }

  /// Loop demonstration has no end: Report according to live content, system does not display progress bars.
  func pictureInPictureControllerTimeRangeForPlayback(_ pictureInPictureController: AVPictureInPictureController) -> CMTimeRange {
    CMTimeRange(start: .negativeInfinity, duration: .positiveInfinity)
  }

  func pictureInPictureControllerIsPlaybackPaused(_ pictureInPictureController: AVPictureInPictureController) -> Bool {
    pausedAt != nil
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    didTransitionToRenderSize newRenderSize: CMVideoDimensions
  ) {}

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    skipByInterval skipInterval: CMTime,
    completion completionHandler: @escaping () -> Void
  ) {
    step(forward: CMTimeGetSeconds(skipInterval) >= 0)
    completionHandler()
  }
}

/**
 * Guidance Screen: Draw a page similar to the iOS "Settings" group list. Move your finger to the target row and click to turn the switch on. There is a message at the bottom indicating the current step.
 * Color values are taken from the system's semantic colors and parsed according to the depth of the script. What is drawn is set by the system, so it should use the system's colors.
 */
enum PictureInPictureGuideRenderer {
  private static let size = CGSize(width: PictureInPictureGuide.frameWidth, height: PictureInPictureGuide.frameHeight)
  private static let cardInset: CGFloat = 36
  private static let cardTop: CGFloat = 104
  private static let rowHeight: CGFloat = 68
  private static let captionHeight: CGFloat = 84
  /// Rhythm of finger movement within a screen: entering, pressing, and feedback after pressing.
  private static let arriveAt = 0.38
  private static let pressAt = 0.46
  private static let settleAt = 0.6

  static func image(script: PictureInPictureGuideScript, elapsed: TimeInterval) -> UIImage {
    let (index, progress) = script.position(at: elapsed)
    let scene = script.scenes[index]
    let traits = UITraitCollection(userInterfaceStyle: script.dark ? .dark : .light)
    func color(_ dynamic: UIColor) -> UIColor { dynamic.resolvedColor(with: traits) }

    let format = UIGraphicsImageRendererFormat()
    format.scale = 1
    format.opaque = true
    return UIGraphicsImageRenderer(size: size, format: format).image { renderer in
      let context = renderer.cgContext
      color(.systemGroupedBackground).setFill()
      context.fill(CGRect(origin: .zero, size: size))

      draw(scene.title, in: CGRect(x: 0, y: 36, width: size.width, height: 44),
           font: .systemFont(ofSize: 32, weight: .semibold), color: color(.label), alignment: .center)

      let card = CGRect(
        x: cardInset, y: cardTop, width: size.width - cardInset * 2, height: rowHeight * CGFloat(scene.rows.count)
      )
      color(.secondarySystemGroupedBackground).setFill()
      UIBezierPath(roundedRect: card, cornerRadius: 22).fill()

      var target = CGPoint(x: card.midX, y: card.midY)
      let pressed = progress >= pressAt
      for (rowIndex, row) in scene.rows.enumerated() {
        let rect = CGRect(x: card.minX, y: card.minY + rowHeight * CGFloat(rowIndex), width: card.width, height: rowHeight)
        if row.target, pressed, row.control == .chevron || row.control == .check {
          // Go to the next page or select an option: The background color for the entire line when pressed.
          context.saveGState()
          UIBezierPath(roundedRect: card, cornerRadius: 22).addClip()
          color(.systemGray4).setFill()
          context.fill(rect)
          context.restoreGState()
        }
        draw(row.label, in: CGRect(x: rect.minX + 24, y: rect.minY, width: rect.width - 150, height: rect.height),
             font: .systemFont(ofSize: 28, weight: row.target ? .semibold : .regular), color: color(.label), alignment: .left)
        let controlCenter = CGPoint(x: rect.maxX - 62, y: rect.midY)
        switch row.control {
        case .toggle:
          let on = row.target ? min(1, max(0, (progress - pressAt) / (settleAt - pressAt))) : 0
          drawToggle(at: controlCenter, on: on, context: context, color: color)
        case .toggleOn:
          drawToggle(at: controlCenter, on: 1, context: context, color: color)
        case .toggleOff:
          drawToggle(at: controlCenter, on: 0, context: context, color: color)
        case .chevron:
          draw("›", in: CGRect(x: rect.maxX - 60, y: rect.minY - 3, width: 36, height: rect.height),
               font: .systemFont(ofSize: 38, weight: .regular), color: color(.tertiaryLabel), alignment: .right)
        case .check:
          if row.target, pressed {
            draw("✓", in: CGRect(x: rect.maxX - 70, y: rect.minY, width: 46, height: rect.height),
                 font: .systemFont(ofSize: 30, weight: .semibold), color: color(.systemBlue), alignment: .right)
          }
        case .none:
          break
        }
        if rowIndex < scene.rows.count - 1 {
          color(.separator).setFill()
          context.fill(CGRect(x: rect.minX + 24, y: rect.maxY - 1, width: rect.width - 24, height: 1))
        }
        if row.target {
          target = row.control == .chevron || row.control == .check
            ? CGPoint(x: rect.midX + 40, y: rect.midY)
            : controlCenter
        }
      }

      // Bottom step: Serial number followed by text.
      let captionRect = CGRect(x: 0, y: size.height - captionHeight, width: size.width, height: captionHeight)
      color(.secondarySystemGroupedBackground).setFill()
      context.fill(captionRect)
      let badge = CGRect(x: cardInset, y: captionRect.midY - 20, width: 40, height: 40)
      color(.label).setFill()
      context.fillEllipse(in: badge)
      draw("\(index + 1)", in: badge, font: .systemFont(ofSize: 24, weight: .bold),
           color: color(.systemBackground), alignment: .center)
      draw(scene.caption,
           in: CGRect(x: badge.maxX + 16, y: captionRect.minY, width: size.width - badge.maxX - 16 - cardInset, height: captionHeight),
           font: .systemFont(ofSize: 28, weight: .semibold), color: color(.label), alignment: .left)

      // Finger: Move from the right bottom to the target, retract slightly when pressed.
      let travel = min(1, max(0, progress / arriveAt))
      let eased = 1 - pow(1 - travel, 3)
      let start = CGPoint(x: size.width - 110, y: size.height - captionHeight - 30)
      let finger = CGPoint(x: start.x + (target.x - start.x) * eased, y: start.y + (target.y - start.y) * eased)
      let pressing = progress >= pressAt && progress < settleAt
      let radius: CGFloat = pressing ? 22 : 28
      let fade = progress > 0.88 ? CGFloat(max(0, (1 - progress) / 0.12)) : 1
      color(.label).withAlphaComponent(0.28 * fade).setFill()
      context.fillEllipse(in: CGRect(x: finger.x - radius, y: finger.y - radius, width: radius * 2, height: radius * 2))
      color(.label).withAlphaComponent(0.5 * fade).setStroke()
      context.setLineWidth(3)
      context.strokeEllipse(in: CGRect(x: finger.x - radius, y: finger.y - radius, width: radius * 2, height: radius * 2))
    }
  }

  private static func drawToggle(at center: CGPoint, on: Double, context: CGContext, color: (UIColor) -> UIColor) {
    let track = CGRect(x: center.x - 34, y: center.y - 21, width: 68, height: 42)
    color(.systemGray4).setFill()
    UIBezierPath(roundedRect: track, cornerRadius: 21).fill()
    color(.systemGreen).withAlphaComponent(CGFloat(on)).setFill()
    UIBezierPath(roundedRect: track, cornerRadius: 21).fill()
    let knobX = track.minX + 3 + CGFloat(on) * (track.width - 42)
    UIColor.white.setFill()
    context.fillEllipse(in: CGRect(x: knobX, y: track.minY + 3, width: 36, height: 36))
  }

  /// Single line, vertically centered, truncate if too large: System text varies greatly in length for different languages, so the screen cannot overflow.
  private static func draw(_ text: String, in rect: CGRect, font: UIFont, color: UIColor, alignment: NSTextAlignment) {
    let paragraph = NSMutableParagraphStyle()
    paragraph.alignment = alignment
    paragraph.lineBreakMode = .byTruncatingTail
    var fitted = font
    var attributes: [NSAttributedString.Key: Any] = [.font: fitted, .foregroundColor: color, .paragraphStyle: paragraph]
    while fitted.pointSize > font.pointSize * 0.7,
          (text as NSString).size(withAttributes: attributes).width > rect.width {
      fitted = fitted.withSize(fitted.pointSize - 1)
      attributes[.font] = fitted
    }
    let height = fitted.lineHeight
    (text as NSString).draw(
      with: CGRect(x: rect.minX, y: rect.midY - height / 2, width: rect.width, height: height),
      options: [.usesLineFragmentOrigin, .truncatesLastVisibleLine],
      attributes: attributes,
      context: nil
    )
  }
}
