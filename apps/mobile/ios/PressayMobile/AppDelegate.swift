import UIKit
import os
import React
import React_RCTAppDelegate
import ReactAppDependencyProvider

@main
class AppDelegate: RCTAppDelegate {
  override func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
    self.moduleName = "PressayMobile"
    self.dependencyProvider = RCTAppDependencyProvider()

    // You can add your custom initial props in the dictionary below.
    // They will be passed down to the ViewController used by React Native.
    self.initialProps = [:]

    // Window reassign to scene under scene lifecycle: Only allows RCTAppDelegate to set up React here.
    // Native factories, where windows and root views are established by PressaySceneDelegate when the scene is connected.
    self.automaticallyLoadReactNativeWindow = false
    return super.application(application, didFinishLaunchingWithOptions: launchOptions)
  }

  override func sourceURL(for bridge: RCTBridge) -> URL? {
    self.bundleURL()
  }

  override func bundleURL() -> URL? {
    #if DEBUG
      RCTBundleURLProvider.sharedSettings().jsBundleURL(forBundleRoot: "index")
    #else
      Bundle.main.url(forResource: "main", withExtension: "jsbundle")
    #endif
  }
}

/**
 * The unique window scene of the host app. Apps that do not use the scene lifecycle since iOS 27 SDK
 * It doesn't start at all on iOS 27, so the window, React Native root view, and jump links all originate from here.
 *
 * `application(_:open:options:)` is no longer called under the scene lifecycle, and it is also present in launchOptions.
 * No more links: Cold start links are only in the connection parameters, hot start links only use `openURLContexts`.
 * Both must be consumed; otherwise, the host identity will inevitably be lost in the most common cold startup scenarios.
 *
 * The class name is fixed by `@objc`. The scene list in Info.plist is instantiated based on this name and does not change with the module name.
 */
@objc(PressaySceneDelegate)
final class PressaySceneDelegate: UIResponder, UIWindowSceneDelegate {
  var window: UIWindow?

  func scene(
    _ scene: UIScene,
    willConnectTo session: UISceneSession,
    options connectionOptions: UIScene.ConnectionOptions
  ) {
    guard let windowScene = scene as? UIWindowScene,
          let appDelegate = UIApplication.shared.delegate as? AppDelegate,
          let moduleName = appDelegate.moduleName else { return }

    let launchURL = connectionOptions.urlContexts.first?.url
    if let launchURL {
      PressayHostReturn.captureLaunchURL(launchURL)
    }
    // `RCTLinkingManager.getInitialURL` Read-only React host's launchOptions: Cold start
    // Link back to the original key position, so that the `Linking.getInitialURL()` of JS can access the "Add Keyboard" deep link.
    let launchOptions: [AnyHashable: Any]? = launchURL.map { [UIApplication.LaunchOptionsKey.url.rawValue: $0] }
    let rootView = appDelegate.rootViewFactory().view(
      withModuleName: moduleName,
      initialProperties: appDelegate.initialProps,
      launchOptions: launchOptions
    )
    let rootViewController = appDelegate.createRootViewController()
    appDelegate.setRootView(rootView, toRootViewController: rootViewController)

    let window = UIWindow(windowScene: windowScene)
    window.rootViewController = rootViewController
    self.window = window
    // There is still a path to read `delegate.window` within React Native, keep it pointing to the actual window.
    appDelegate.window = window
    window.makeKeyAndVisible()
    scheduleWindowControlsAvoidance()
  }

  func sceneDidBecomeActive(_ scene: UIScene) {
    scheduleWindowControlsAvoidance()
  }

  /**
   * In iPad Windowed Mode (starting with iPadOS 26), there is a system window control button in the upper left corner, which is not counted as part of the normal security area.
   * The return button at the top of the page and the dictionary search box are directly below it, so it's covered and cannot be clicked. The system warns to "avoid its safe zone."
   * Separately provided, the difference between the two is added to the additional security area in the root view controller. The entire area at the top of the page is moved below the button.
   * The React Native security area component reads from this security area, so there's no need for separate handling of pages.
   * The iPhone and iPad "full-screen App" does not have this button, with a difference of 0.
   *
   * The system has not arranged the buttons properly when the window is just connected or resized. Measure again in the next layout cycle; the target value obtained may not be consistent.
   * Variable amount change, repeated execution results remain unchanged.
   */
  private func scheduleWindowControlsAvoidance() {
    DispatchQueue.main.async { [weak self] in self?.avoidWindowControls() }
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in self?.avoidWindowControls() }
  }

  private func avoidWindowControls() {
    // The UIKit SDK starting from Xcode 26 (Swift 6.2) has declared the following window avoidance interface.
    #if compiler(>=6.2)
      guard #available(iOS 26.0, *),
            let controller = window?.rootViewController,
            let view = controller.viewIfLoaded else { return }
      let applied = controller.additionalSafeAreaInsets.top
      let plain = view.safeAreaInsets.top - applied
      let clearOfControls = view.edgeInsets(for: .safeArea(cornerAdaptation: .vertical)).top
      let extra = max(0, (clearOfControls - plain).rounded())
      guard abs(extra - applied) >= 1 else { return }
      controller.additionalSafeAreaInsets.top = extra
    #endif
  }

  /** The only entry point to the host app when starting up (during hot start) via the keyboard. */
  func scene(_ scene: UIScene, openURLContexts URLContexts: Set<UIOpenURLContext>) {
    for context in URLContexts {
      PressayHostReturn.captureLaunchURL(context.url)
      // After consuming the native side host identity, forwarding is still required: the "Add Keyboard" deep link on the keyboard should be consumed by the JS routing.
      // `RCTLinkingManager` is the only way for the JS side `Linking` to receive the URL event.
      var options: [UIApplication.OpenURLOptionsKey: Any] = [.openInPlace: context.options.openInPlace]
      if let sourceApplication = context.options.sourceApplication {
        options[.sourceApplication] = sourceApplication
      }
      RCTLinkingManager.application(UIApplication.shared, open: context.url, options: options)
    }
  }

  /**
   * `RCTAppDelegate` When creating a custom window, it will set itself as an agent for the window scene. The window size is sent via this callback.
   * Change Notice (Dimensions in JS depends on it); the scene has been changed to be handled by this class, so this is the responsibility here.
   */
  func windowScene(
    _ windowScene: UIWindowScene,
    didUpdate previousCoordinateSpace: UICoordinateSpace,
    interfaceOrientation previousInterfaceOrientation: UIInterfaceOrientation,
    traitCollection previousTraitCollection: UITraitCollection
  ) {
    NotificationCenter.default.post(name: .RCTWindowFrameDidChange, object: self)
    scheduleWindowControlsAvoidance()
  }
}

/**
 * Host round-trip return segment.
 *
 * iOS does not provide a "return to caller" mechanism; opening directly by bundle id does not expose any corresponding public elements (Apple DTS has explicitly stated this).
 * FB22247647 / FB24235692 not closed); builds that reference its private implementation have been automatically scanned by the App Store
 * Criterion 2.5.1 Rejection. Therefore, only the public interface is used here: the host is directly opened within the scheme table, and the system reports that it was not opened.
 * Or if the host is not in the table, it is handed over to a slide-back guidance.
 */
enum PressayHostReturn {
  /**
   * This jump serves only for the "last keyboard click". Time limits are invalid: users may abandon the jump.
   * Instead, manually start recording in the host app. At that time, moving him to an old host was a pure mistake.
   */
  private static let pendingTTL: TimeInterval = 30

  private static var pendingHostBundleIdentifier: String?
  private static var pendingCapturedAt = Date.distantPast
  /** The keyboard input is initiated within the host app's own input field: there is no "original app" to return to, so this step does not exist. */
  private static var selfHostCapturedAt = Date.distantPast
  /**
   * The keyboard jumped, but without the host identity: the identity could not be read, yet the keyboard still jumped. This occurrence did indeed happen.
   * Do not confuse this with "no redirection" – the latter will be treated by the interface as the host app's own input box, and neither the brand page nor the slide back guidance will appear.
   * User remains on the homepage while recording is in progress (real device evidence).
   */
  private static var unidentifiedJumpAt = Date.distantPast

  /** DeepChain only carries host identity; requestId is still managed by the App Group mailbox and is not repeated in the URL. */
  static func captureLaunchURL(_ url: URL) {
    guard url.scheme == "pressay" else { return }
    let host = URLComponents(url: url, resolvingAgainstBaseURL: false)?
      .queryItems?
      .first { $0.name == "host" }?
      .value
    if let host, host == Bundle.main.bundleIdentifier {
      pendingHostBundleIdentifier = nil
      selfHostCapturedAt = Date()
      trace("launch url: host is the main app itself")
      return
    }
    selfHostCapturedAt = Date.distantPast
    pendingHostBundleIdentifier = (host?.isEmpty ?? true) ? nil : host
    pendingCapturedAt = Date()
    unidentifiedJumpAt = pendingHostBundleIdentifier == nil && url.host == "standby-recovery" ? Date() : Date.distantPast
    trace("launch url \(url.absoluteString) -> host \(pendingHostBundleIdentifier ?? "(nil)")")
  }

  /** Is there another step waiting to be taken: whether the return journey should wait for the PIP to be established depends on whether the application will actually leave the foreground at this moment. */
  static var hasPendingHost: Bool {
    pendingHostBundleIdentifier != nil && Date().timeIntervalSince(pendingCapturedAt) <= pendingTTL
  }

  /**
   * Called only after confirmation of recording, and consumed only once: Jumping back will cause the host app to leave the foreground. It must be done by PiP.
   * Obtain the audio collection qualification, and the engine must actually run; otherwise, the qualification will be lost once you leave the foreground.
   *
   * Whether it succeeded or not is determined by the system's return result, and it was handed over by `completion`. Do not check first to see if it can be opened:
   * Querying the Info.plist allowlist with a limit of 50 items, opening itself is not restricted by.
   */
  /**
   * Host of this keyboard request: `self` is the host app itself, `other` is another app that appears with its own identity.
   * `unknown` indicates that there is no redirection (host app is ready) or the identity has expired. It is handed over to the interface along with the recording event.
   */
  static var hostKind: String {
    if Date().timeIntervalSince(selfHostCapturedAt) <= pendingTTL { return "self" }
    if hasPendingHost || Date().timeIntervalSince(unidentifiedJumpAt) <= pendingTTL { return "other" }
    return "unknown"
  }

  static func returnToHostIfRequested(completion: @escaping (Bool) -> Void) {
    if hostKind == "self" {
      trace("return: host is the main app itself, nothing to return to")
      completion(true)
      return
    }
    guard let bundleIdentifier = pendingHostBundleIdentifier else {
      // The step without identity has been concluded: no return occurred, and the interface switched to a slide-back guidance.
      unidentifiedJumpAt = Date.distantPast
      trace("return: no pending host")
      completion(false)
      return
    }
    let fresh = Date().timeIntervalSince(pendingCapturedAt) <= pendingTTL
    pendingHostBundleIdentifier = nil
    guard fresh else {
      trace("return: \(bundleIdentifier) expired")
      completion(false)
      return
    }
    // The off-table host is handled by the slide-back transition from KeyboardReturnScreen.
    guard let url = returnURL(forHostBundleIdentifier: bundleIdentifier) else {
      trace("return: \(bundleIdentifier) not in scheme table")
      completion(false)
      return
    }
    UIApplication.shared.open(url, options: [:]) { opened in
      trace("return: \(bundleIdentifier) via scheme \(url.absoluteString) opened=\(opened)")
      completion(opened)
    }
  }

  /**
   * Log output from the host app cannot be sent to idevicesyslog (confirmed on actual devices), but os_log can be sent successfully. Please also note the relevant markings.
   * PressayHostIdentity.m, shared between keyboard sides, one filter covers all keyboard operations → host app → host chain.
   *
   * Only in DEBUG build output (development channel not connected to runtime). Parameters as follows:
   * `@autoclosure` Input: No output in Release, and the string concatenation at the call point is not evaluated.
   */
  static func trace(_ line: @autoclosure () -> String) {
    #if DEBUG
      os_log("PressayHostIdentity %{public}@", line())
    #endif
  }

  static func returnURL(forHostBundleIdentifier bundleIdentifier: String) -> URL? {
    guard let scheme = hostSchemes[bundleIdentifier] else { return nil }
    return URL(string: scheme.contains("://") ? scheme : "\(scheme)://")
  }

  /**
   * Host bundle id → URL scheme. The entry provides as much information as available: written incorrectly or when the host is not installed.
   * The system reports that it is not turned on, and will only downgrade to a sliding back to the prompt, without leaving the user midway.
   * No upper limit on the number of entries, included in "Where Really Voice Input Is Used".
   */
  static let hostSchemes: [String: String] = [
    "com.apple.mobilenotes": "mobilenotes",
    "com.apple.mobilesafari": "x-safari-https",
    "com.apple.MobileSMS": "sms",
    "com.tencent.xin": "weixin",
    "com.tencent.mqq": "mqq",
    "com.sina.weibo": "sinaweibo",
    "com.xingin.discover": "xhsdiscover",
    "com.zhihu.ios": "zhihu",
    "com.laiwang.DingTalk": "dingtalk",
    "com.ss.iphone.ugc.Aweme": "snssdk1128",
    "com.bytedance.ee.lark": "feishu",
    "com.larksuite.lark": "lark",
    "com.openai.chat": "openai",
    "com.anthropic.claude": "claude",
    "com.google.gemini": "googlegemini",
    "com.google.chrome.ios": "googlechrome",
    "com.google.Gmail": "googlegmail",
    "com.google.Docs": "googledocs",
    "com.microsoft.Office.Outlook": "ms-outlook",
    "com.microsoft.skype.teams": "msteams",
    "net.whatsapp.WhatsApp": "whatsapp",
    "ph.telegra.Telegraph": "tg",
    "com.tinyspeck.chatlyio": "slack",
    "notion.id": "notion",
    "com.reddit.Reddit": "reddit",
    "com.burbn.instagram": "instagram",
    "com.atebits.Tweetie2": "twitter",
    "com.spotify.client": "spotify",
    "com.hammerandchisel.discord": "discord",
    "com.linear.ios": "linear",
    // The following is the measured bundle id from the actual device with installed application, used to complete the Chinese input scenarios missing in the Typeless manifest.
    "com.apple.mobilemail": "mailto",
    "com.apple.reminders": "x-apple-reminderkit",
    "com.apple.mobilecal": "calshow",
    "com.tencent.ww": "wxwork",
    "ai.perplexity.app": "perplexity-app",
    "ai.x.GrokApp": "com.grokapp",
    "com.burbn.barcelona": "barcelona",
    "com.zhiliaoapp.musically": "tiktok",
    "tv.danmaku.bilianime": "bilibili",
    "com.dianping.dpscope": "dianping",
    "com.tencent.weread": "weread",
    "com.google.Drive": "googledrive",
    "com.google.ios.youtube": "youtube",
    "com.google.Maps": "googlemaps",
    "com.brave.ios.browser": "brave",
    "com.duckduckgo.mobile.ios": "ddgQuickLink",
    "com.cardify.tinder": "tinder",
    "org.whispersystems.signal": "sgnl",
    "com.facebook.Messenger": "fb-messenger",
    "com.taobao.taobao4iphone": "taobao",
    // Typeless iOS 2.3.1: Entries in the backtracking table that exist, and those that do not exist.
    "com.apple.Maps": "maps",
    "com.apple.journal": "moments",
    "com.microsoft.copilot": "copilotn",
    "com.facebook.Facebook": "fb",
    "com.evernote.iPhone.Evernote": "evernote",
    "com.atlassian.jira.app": "jira",
    "com.monday.monday": "monday",
    "com.fogcreek.trello": "trello",
    "com.substack.Substack": "substack",
    "com.toyopagroup.picaboo": "snapchat",
    "doordash.DoorDashConsumer": "doordash",
    "com.ubercab.UberClient": "uber",
    "com.ubercab.UberEats": "ubereats",
    "com.walmart.electronics": "walmart",
    "com.amazon.Amazon": "amazonpay",
    "com.netflix.Netflix": "nflx",
    // Common input scenarios for additional charges after removing the 50 limit.
    "com.alipay.iphoneclient": "alipay",
    "com.360buy.jdmobile": "openapp.jdmobile",
    "com.meituan.imeituan": "imeituan",
    "com.xunmeng.pinduoduo": "pinduoduo",
    "com.taobao.fleamarket": "fleamarket",
    "com.baidu.BaiduMobile": "baiduboxapp",
    "com.douban.frodo": "douban",
    "com.tencent.meeting": "wemeet",
    "com.tencent.qqmail": "qqmail",
    "jp.naver.line": "line",
    "com.iwilab.KakaoTalk": "kakaotalk",
    "com.linkedin.LinkedIn": "linkedin",
    "us.zoom.videomeetings": "zoomus",
    "com.microsoft.Office.Word": "ms-word",
    "com.microsoft.Office.Excel": "ms-excel",
    "com.microsoft.Office.Powerpoint": "ms-powerpoint",
    "com.microsoft.onenote": "onenote",
    "com.microsoft.msedge": "microsoft-edge",
    "org.mozilla.ios.Firefox": "firefox",
    "net.shinyfrog.bear-iOS": "bear",
    "md.obsidian": "obsidian",
    "com.culturedcode.ThingsiPhone": "things",
    "com.todoist.ios": "todoist",
  ]
}
