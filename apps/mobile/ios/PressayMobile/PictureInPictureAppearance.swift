import Foundation
import ObjectiveC

/// Non-public interface boundaries of the PiP appearance; only adjust the classification, style, and controls, without changing the active state of the PiP or microphone.
enum PictureInPictureAppearance {
  /// Pegasus Content Type QNBacklink: If either side is active, the system allows two PiPs to coexist instead of the latter taking over the former.
  static let carrierContentType = 6
  /// Pegasus's SelfView carrier style: no control layer.
  static let carrierProxyStyle = 5

  private static let adapterClassName = "AVPictureInPicturePlatformAdapter"
  private static var installed: Set<String> = []

  /// Pegasus always dynamically detects this callback from the proxy's delegate (AVKit's adapter), and directly uses the return value if detected.
  /// The adapter has not been implemented myself, so it will be added. It must be called before creating the AVPictureInPictureController.
  static func installCarrierContentType(
    onClassNamed className: String = adapterClassName,
    selectorName: String = "pictureInPictureProxyContentType:"
  ) -> Bool {
    let contentType: @convention(block) (AnyObject, AnyObject?) -> Int = { _, _ in carrierContentType }
    return install(contentType, onClassNamed: className, selectorName: selectorName, argumentCount: 3, addingWithTypes: "q24@0:8@16")
  }

  /// The style is only delivered to the system upon initialization by the proxy, and must be called before creating the AVPictureInPictureController.
  /// The controlsStyle of AVKit cannot be mapped to SelfView, so the adapter's method for applying the style to the proxy has been replaced.
  static func installCarrierStyle(
    onClassNamed className: String = adapterClassName,
    selectorName: String = "_proxyControlsStyle"
  ) -> Bool {
    let style: @convention(block) (AnyObject) -> Int = { _ in carrierProxyStyle }
    return install(style, onClassNamed: className, selectorName: selectorName, argumentCount: 2, addingWithTypes: nil)
  }

  /// AVKit rewrites the content type each time it syncs the playback status according to its own controlsStyle (0→On-demand or Live, 1→3, 2→4). Other values remain unchanged.
  /// When the carrier is in place, take 3 to retain QNBacklink; 2 will convert it to 4 after startup, and the carrier will then be reclaimed by the subsequent PiP.
  static let carrierControlsStyle = 3
  /// If the host is not ready, hide only the controls. Picture in Picture remains mutually exclusive with other apps.
  static let fallbackControlsStyle = 2

  static func applyControlsStyle(on controller: NSObject, carrierInstalled: Bool) -> Bool {
    guard controller.responds(to: NSSelectorFromString("setControlsStyle:")) else { return false }
    controller.setValue(carrierInstalled ? carrierControlsStyle : fallbackControlsStyle, forKey: "controlsStyle")
    return true
  }

  /// Diagnostic: The proxy actually holds a style that cannot be read, returning nil.
  static func proxyStyle(of controller: NSObject) -> Int? {
    guard controller.responds(to: NSSelectorFromString("platformAdapter")),
          let adapter = controller.value(forKey: "platformAdapter") as? NSObject,
          adapter.responds(to: NSSelectorFromString("pegasusProxy")),
          let proxy = adapter.value(forKey: "pegasusProxy") as? NSObject,
          proxy.responds(to: NSSelectorFromString("controlsStyle"))
    else { return nil }
    return proxy.value(forKey: "controlsStyle") as? Int
  }

  /// Diagnostic: The type of content provided by the proxy to the system, cannot be read and returns nil.
  static func proxyContentType(of controller: NSObject) -> Int? {
    guard controller.responds(to: NSSelectorFromString("platformAdapter")),
          let adapter = controller.value(forKey: "platformAdapter") as? NSObject,
          adapter.responds(to: NSSelectorFromString("pegasusProxy")),
          let proxy = adapter.value(forKey: "pegasusProxy") as? NSObject,
          proxy.responds(to: NSSelectorFromString("playbackState")),
          let playbackState = proxy.value(forKey: "playbackState") as? NSObject,
          playbackState.responds(to: NSSelectorFromString("contentType"))
    else { return nil }
    return playbackState.value(forKey: "contentType") as? Int
  }

  /// Only replace when there is a method with the same name and the signature is "given number of parameters, returns NSInteger"; never replace based on incorrect calling conventions.
  /// Only added when a method is provided, otherwise omitted.
  private static func install(
    _ block: Any,
    onClassNamed className: String,
    selectorName: String,
    argumentCount: UInt32,
    addingWithTypes types: String?
  ) -> Bool {
    let key = "\(className).\(selectorName)"
    if installed.contains(key) { return true }
    guard let targetClass = NSClassFromString(className) else { return false }
    let selector = NSSelectorFromString(selectorName)
    if let method = class_getInstanceMethod(targetClass, selector) {
      guard method_getNumberOfArguments(method) == argumentCount else { return false }
      let returnType = method_copyReturnType(method)
      defer { free(returnType) }
      guard String(cString: returnType) == "q" else { return false }
      method_setImplementation(method, imp_implementationWithBlock(block))
    } else {
      guard let types, class_addMethod(targetClass, selector, imp_implementationWithBlock(block), types) else { return false }
    }
    installed.insert(key)
    return true
  }
}
