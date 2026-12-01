import AVFoundation
import AVKit
import CoreGraphics
import CoreMedia
import UIKit
import os

/**
 * PiP diagnostics are only available in DEBUG build outputs (development channel not connected to the runtime). Parameters are as follows:
 * `@autoclosure` Input: No output in Release, and the string concatenation at the call point is not evaluated.
 */
private func pipTrace(_ line: @autoclosure () -> String) {
  #if DEBUG
    os_log("PressayHostIdentity pip %{public}@", line())
  #endif
}

/// Active and invisible system-in-view system to handle keyboard audio capture qualifications.
///
/// The screen shows a pure black bar at the sub-pixel level. The controls are hidden by PictureInPictureAppearance. The microphone is only
/// The voice run initiated by the user is started by PressayMobileRuntime, and the system recording indicator is not affected.
final class PictureInPictureStandby: NSObject {
  /// All carrying frames are painted black. The State is only used for diagnostics and caller semantics; it is never displayed on the screen: a full-width one.
  /// The status color thin line is clearly visible on the actual machine, while the PiP does not have the responsibility of presenting information.
  enum State: Equatable {
    case standby
    case connecting
    case sustained
    case refining
    case needsAttention
  }

  /// Picture size: 5280:1, with the picture height reduced to 0.07pt; system controls must be hidden separately.
  private static let frameWidth = 10560
  private static let frameHeight = 2
  /// The maximum width of the AVKit PIP window; if the source view exceeds this width, it will only expand the window geometry, without any additional concealment.
  private static let maxPictureInPictureWidth: CGFloat = 369
  private static var frameAspect: CGFloat { CGFloat(frameWidth) / CGFloat(frameHeight) }

  private var displayLayer: AVSampleBufferDisplayLayer?
  private var controller: AVPictureInPictureController?
  private var hostView: UIView?
  private var startupFrameTimer: Timer?
  private var startTimeout: DispatchWorkItem?
  private var possibleObservation: NSKeyValueObservation?
  private var startRequested = false
  private var pendingStart: ((Result<Void, Error>) -> Void)?
  private var stoppingProgrammatically = false
  private var state: State = .standby
  private var renderedState: State?

  var onUserStopped: (() -> Void)?

  /// The PiP has been taken over by the system (FGActive is now in active possession).
  var isActive: Bool {
    controller?.isPictureInPictureActive == true
  }

  /// Established or active: All guidance must be removed before it can be initiated.
  var isRunning: Bool {
    controller != nil || pendingStart != nil
  }

  /// The status surface is redrawn only when there is a real change during the voice phase; no video frame loop runs in idle states.
  func update(_ next: State) {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { self.update(next) }
      return
    }
    guard state != next || renderedState != next else { return }
    state = next
    enqueueFrame()
  }

  func start(completion: @escaping (Result<Void, Error>) -> Void) {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { self.start(completion: completion) }
      return
    }
    if isActive {
      completion(.success(()))
      return
    }
    // In progress: Created after the same creation, rather than starting over. The return journey awaits this instance.
    if let pending = pendingStart {
      pendingStart = { result in
        pending(result)
        completion(result)
      }
      return
    }
    guard AVPictureInPictureController.isPictureInPictureSupported() else {
      completion(.failure(error("error.pip.unsupported")))
      return
    }

    stopOnMain(cleanupOnly: true)
    pendingStart = completion
    stoppingProgrammatically = false
    startRequested = false
    state = .standby
    renderedState = nil

    guard let rootView = presentedRootView(), rootView.window != nil else {
      finishStart(.failure(error("error.pip.ui_not_ready")))
      return
    }

    let displayLayer = AVSampleBufferDisplayLayer()
    self.displayLayer = displayLayer
    // The source layer must be displayed in a visible window, and the first frame must be visible; otherwise, the real device will not allow PIP.
    // The source view maintains the same aspect ratio as the carrying frame. The width should not exceed 369 points, ensuring the window aligns with the restore animation.
    // All use sub-pixel heights. The geometry itself does not hide the system's shutdown, resume, and loading controls.
    let width = min(rootView.bounds.width, Self.maxPictureInPictureWidth)
    let height = width / Self.frameAspect
    let view = UIView(frame: CGRect(
      x: 0,
      y: max(0, rootView.bounds.maxY - height),
      width: width,
      height: height
    ))
    view.backgroundColor = .black
    view.isOpaque = true
    view.clipsToBounds = true
    view.isUserInteractionEnabled = false
    displayLayer.frame = view.bounds
    displayLayer.videoGravity = .resizeAspectFill
    view.layer.addSublayer(displayLayer)
    rootView.addSubview(view)
    rootView.layoutIfNeeded()
    CATransaction.flush()
    hostView = view

    enqueueFrame(force: true)
    let source = AVPictureInPictureController.ContentSource(
      sampleBufferDisplayLayer: displayLayer,
      playbackDelegate: self
    )
    // The content type and style are delivered to the system only upon initialization by the proxy. They must be created and positioned before the controller. The content type is responsible for carrying the content.
    // Coexist with other apps' PiP (meetings, videos) without overlapping each other. Remove the control layer (see standby "PiP appearance").
    let carrierContentTypeInstalled = PictureInPictureAppearance.installCarrierContentType()
    let carrierStyleInstalled = PictureInPictureAppearance.installCarrierStyle()
    let controller = AVPictureInPictureController(contentSource: source)
    controller.delegate = self
    controller.requiresLinearPlayback = true
    let controlsStyleApplied = PictureInPictureAppearance.applyControlsStyle(
      on: controller,
      carrierInstalled: carrierContentTypeInstalled && carrierStyleInstalled
    )
    pipTrace("""
    carrier content type installed=\(carrierContentTypeInstalled) \
    carrier style installed=\(carrierStyleInstalled) \
    proxy style=\(PictureInPictureAppearance.proxyStyle(of: controller).map(String.init) ?? "nil") \
    controls style applied=\(controlsStyleApplied)
    """)
    // In AVKit, this property is alwaysStartsAutomaticallyWhenEnteringBackground:
    // Turn it off, _updatePictureInPictureShouldStartWhenEnteringBackground is directly set to NO.
    // Calling startPictureInPicture from the background also results in a prohibited error (confirmed by real device logs).
    controller.canStartPictureInPictureAutomaticallyFromInline = true
    self.controller = controller
    controller.invalidatePlaybackState()

    possibleObservation = controller.observe(
      \.isPictureInPicturePossible,
      options: [.initial, .new]
    ) { [weak self] _, _ in
      DispatchQueue.main.async { self?.attemptStart() }
    }

    // The startup phase continues to retransmit the first frame and repeatedly attempts to take over: The real device's AVKit must consume the first frame before proceeding.
    // Possible is true, and possible will fluctuate during the setup phase. PiP will stop the timer once it becomes active.
    let timer = Timer(timeInterval: 0.25, repeats: true) { [weak self] timer in
      guard let self, self.pendingStart != nil else {
        timer.invalidate()
        return
      }
      self.enqueueFrame(force: true)
      self.attemptStart()
    }
    startupFrameTimer = timer
    RunLoop.main.add(timer, forMode: .common)

    let timeout = DispatchWorkItem { [weak self] in
      guard let self, self.pendingStart != nil else { return }
      pipTrace("""
      unavailable after timeout ready=\(self.isDisplayLayerReady) \
      possible=\(self.controller?.isPictureInPicturePossible == true) \
      requested=\(self.startRequested)
      """)
      self.finishStart(.failure(self.error("error.pip.unavailable")))
      self.stopOnMain(cleanupOnly: true)
    }
    startTimeout = timeout
    DispatchQueue.main.asyncAfter(deadline: .now() + 15, execute: timeout)
  }

  func stop() {
    guard Thread.isMainThread else {
      DispatchQueue.main.async { self.stop() }
      return
    }
    stoppingProgrammatically = true
    startTimeout?.cancel()
    startTimeout = nil
    if controller?.isPictureInPictureActive == true {
      controller?.stopPictureInPicture()
    } else {
      stopOnMain(cleanupOnly: true)
    }
  }

  /**
   * On-site startup at the front desk (Typeless empirical path: AVKit printing)
   * `_sceneActivationState == 0 for start pictureinpicture`, 0 indicates foregroundActive.
   * If you try to call it again from the background, it will be judged as prohibited. The status will drop back to 0 from 1, and assertions will never be established.
   *
   * It is necessary to try repeatedly rather than making a decision at just one transition of isPictureInPicturePossible.
   * On real device, AVKit will oscillate the state between 1 and 0 during the setup phase. When KVO callbacks are dispatched to the main thread
   * The window has already been closed, and startPictureInPicture directly sets the `failed; status = 0` and does not attempt to retry anymore.
   */
  private func attemptStart() {
    guard pendingStart != nil, let controller else { return }
    guard !controller.isPictureInPictureActive else { return }
    guard UIApplication.shared.applicationState == .active else { return }
    guard controller.isPictureInPicturePossible else { return }
    startRequested = true
    controller.startPictureInPicture()
  }

  private func enqueueFrame(force: Bool = false) {
    guard let displayLayer else { return }
    if displayLayer.status == .failed {
      pipTrace("sample buffer display layer failed")
      displayLayer.flush()
      renderedState = nil
    }
    guard force || renderedState != state else { return }
    guard let sample = makeSampleBuffer() else { return }
    displayLayer.enqueue(sample)
    renderedState = state
  }

  private var isDisplayLayerReady: Bool {
    if #available(iOS 17.4, *) {
      return displayLayer?.isReadyForDisplay == true
    }
    return displayLayer?.status == .rendering
  }

  private func makeSampleBuffer() -> CMSampleBuffer? {
    // The size of the System PiP window is determined by the aspect ratio: AVKit scales the screen proportionally to a maximum width of 369pt.
    // Added preferredContentSize.5280:1 to ensure the height is set to 0.07pt—the window exists, and the assertion holds.
    // Neither visible nor touchable (same proportion as Typeless real device log).
    // To obtain the FGActive audio capture qualification, the status is to be submitted to Live Activity.
    let width = Self.frameWidth
    let height = Self.frameHeight
    let attributes: [CFString: Any] = [
      kCVPixelBufferCGImageCompatibilityKey: true,
      kCVPixelBufferCGBitmapContextCompatibilityKey: true,
      kCVPixelBufferIOSurfacePropertiesKey: [:] as CFDictionary,
    ]
    var pixelBuffer: CVPixelBuffer?
    guard CVPixelBufferCreate(
      kCFAllocatorDefault,
      width,
      height,
      kCVPixelFormatType_32BGRA,
      attributes as CFDictionary,
      &pixelBuffer
    ) == kCVReturnSuccess, let pixelBuffer else { return nil }

    CVPixelBufferLockBaseAddress(pixelBuffer, [])
    defer { CVPixelBufferUnlockBaseAddress(pixelBuffer, []) }
    guard let base = CVPixelBufferGetBaseAddress(pixelBuffer),
          let context = CGContext(
            data: base,
            width: width,
            height: height,
            bitsPerComponent: 8,
            bytesPerRow: CVPixelBufferGetBytesPerRow(pixelBuffer),
            space: CGColorSpaceCreateDeviceRGB(),
            bitmapInfo: CGImageAlphaInfo.premultipliedFirst.rawValue
              | CGBitmapInfo.byteOrder32Little.rawValue
          ) else { return nil }

    // First, generate a complete card on the standard UIKit canvas, then write it as a CGImage into a pixel buffer in one go.
    // The old implementation directly drew NSString into the unrotated CVPixelBuffer context, causing the text on the real device to be horizontally mirrored.
    let rendererFormat = UIGraphicsImageRendererFormat()
    rendererFormat.scale = 1
    rendererFormat.opaque = true
    let image = UIGraphicsImageRenderer(
      size: CGSize(width: width, height: height),
      format: rendererFormat
    ).image { renderer in
      // Pure black, and unchanged with state changes: PiP is only used for those with FGActive audio capture rights and does not handle information presentation.
      // (Status handed over to Live Activity). Once the status color is drawn here, the window with sub-pixel high resolution becomes a full-width line.
      // The bright thin line—on the actual device, it is this line that causes the "invisible carrier" to fail.
      let card = renderer.cgContext
      UIColor.black.setFill()
      card.fill(CGRect(x: 0, y: 0, width: width, height: height))
    }
    guard let cardImage = image.cgImage else { return nil }
    // The coordinate origin of CGContextDrawImage is opposite to that of UIKit; only vertical coordinate correction is performed, and the x-axis is never mirrored.
    context.translateBy(x: 0, y: CGFloat(height))
    context.scaleBy(x: 1, y: -1)
    context.draw(cardImage, in: CGRect(x: 0, y: 0, width: width, height: height))

    var format: CMVideoFormatDescription?
    guard CMVideoFormatDescriptionCreateForImageBuffer(
      allocator: kCFAllocatorDefault,
      imageBuffer: pixelBuffer,
      formatDescriptionOut: &format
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
    // This is a real-time status card, not seekable media; immediate display avoids host-time and PiP itself.
    // Inconsistent playback timeline, causing the layer never having a ready first frame.
    if let attachments = CMSampleBufferGetSampleAttachmentsArray(sample, createIfNecessary: true) {
      let dictionary = unsafeBitCast(
        CFArrayGetValueAtIndex(attachments, 0),
        to: CFMutableDictionary.self
      )
      CFDictionarySetValue(
        dictionary,
        Unmanaged.passUnretained(kCMSampleAttachmentKey_DisplayImmediately).toOpaque(),
        Unmanaged.passUnretained(kCFBooleanTrue).toOpaque()
      )
    }
    return sample
  }

  private func finishStart(_ result: Result<Void, Error>) {
    startTimeout?.cancel()
    startTimeout = nil
    startupFrameTimer?.invalidate()
    startupFrameTimer = nil
    let completion = pendingStart
    pendingStart = nil
    completion?(result)
  }

  private func stopOnMain(cleanupOnly: Bool) {
    startTimeout?.cancel()
    startTimeout = nil
    possibleObservation?.invalidate()
    possibleObservation = nil
    startRequested = false
    startupFrameTimer?.invalidate()
    startupFrameTimer = nil
    displayLayer?.flushAndRemoveImage()
    displayLayer = nil
    renderedState = nil
    hostView?.removeFromSuperview()
    hostView = nil
    controller?.delegate = nil
    controller = nil
    if pendingStart != nil {
      finishStart(.failure(error("error.pip.stopped")))
    }
    if !cleanupOnly {
      stoppingProgrammatically = false
    }
  }

  private func presentedRootView() -> UIView? {
    let scene = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .first { $0.activationState == .foregroundActive }
    return scene?.windows.first(where: \.isKeyWindow)?.rootViewController?.view
  }

  /**
   * PiP failure currently only logs to os_log, but it is an NSError in `LocalizedError` format—the documentation was originally written for this context.
   * Viewed by user ("Please keep Pressay in front of the screen and try again"). It will be displayed as it is on the interface the next time it is accessed.
   * So here, we choose to use three languages, rather than waiting until it gets leaked before making changes.
   */
  private func error(_ key: String) -> NSError {
    NSError(domain: "PressayPictureInPicture", code: 1, userInfo: [NSLocalizedDescriptionKey: PressayAppStrings.text(key)])
  }
}

extension PictureInPictureStandby: AVPictureInPictureControllerDelegate {
  func pictureInPictureControllerDidStartPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
    // It is necessary to retain the following: Clearing will set playerController.isPlaying to NO.
    // The system immediately determines it is prohibited, and the PiP is revoked. The qualification to capture audio is also lost.
    pipTrace("active; source view \(NSCoder.string(for: hostView?.frame ?? .zero))")
    #if DEBUG
      if pictureInPictureController.responds(to: NSSelectorFromString("controlsStyle")) {
        pipTrace("active controls style=\(pictureInPictureController.value(forKey: "controlsStyle") ?? "nil")")
      }
      pipTrace("""
      active proxy style=\(PictureInPictureAppearance.proxyStyle(of: pictureInPictureController).map(String.init) ?? "nil") \
      content type=\(PictureInPictureAppearance.proxyContentType(of: pictureInPictureController).map(String.init) ?? "nil")
      """)
    #endif
    finishStart(.success(()))
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    failedToStartPictureInPictureWithError error: Error
  ) {
    // Failure in the setup phase is not the end: A rejection during the state fluctuation period is just a missed opportunity.
    // Let the startup timer retry until the timeout ends the attempt.
    pipTrace("start attempt failed \(error.localizedDescription)")
    guard pendingStart == nil else { return }
    stopOnMain(cleanupOnly: true)
  }

  func pictureInPictureControllerDidStopPictureInPicture(_ pictureInPictureController: AVPictureInPictureController) {
    let notify = !stoppingProgrammatically
    stopOnMain(cleanupOnly: false)
    if notify { onUserStopped?() }
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    restoreUserInterfaceForPictureInPictureStopWithCompletionHandler completionHandler: @escaping (Bool) -> Void
  ) {
    completionHandler(true)
  }
}

extension PictureInPictureStandby: AVPictureInPictureSampleBufferPlaybackDelegate {
  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    setPlaying playing: Bool
  ) {}

  // The carrying image does not have a media timeline, which remains invalid; it does not hide system controls.
  // Invisible still relies on sub-pixel geometry and the PictureInPictureAppearance settings before startup.
  func pictureInPictureControllerTimeRangeForPlayback(
    _ pictureInPictureController: AVPictureInPictureController
  ) -> CMTimeRange {
    .invalid
  }

  func pictureInPictureControllerIsPlaybackPaused(
    _ pictureInPictureController: AVPictureInPictureController
  ) -> Bool {
    false
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    didTransitionToRenderSize newRenderSize: CMVideoDimensions
  ) {
    // This is the window size that the system actually adopts, and it is the only hard evidence to determine whether "sub-pixel loading" holds true.
    // If it does not maintain a ratio of 5280:1, it indicates that AVKit has constrained the window to its minimum height.
    // No matter how the carrying frame is resized or colored, it cannot become invisible.
    pipTrace("""
    render size \(newRenderSize.width)x\(newRenderSize.height) \
    from frame \(Self.frameWidth)x\(Self.frameHeight)
    """)
  }

  func pictureInPictureController(
    _ pictureInPictureController: AVPictureInPictureController,
    skipByInterval skipInterval: CMTime,
    completion completionHandler: @escaping () -> Void
  ) {
    completionHandler()
  }

  func pictureInPictureControllerShouldProhibitBackgroundAudioPlayback(
    _ pictureInPictureController: AVPictureInPictureController
  ) -> Bool {
    // Return true to indicate that the system should not have audio in the backend of this App, and the entire backend of Pressay collects audio.
    // It is being built on the audio background process; this must be allowed to proceed.
    false
  }
}
