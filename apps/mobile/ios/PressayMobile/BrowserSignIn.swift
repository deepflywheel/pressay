import AuthenticationServices
import Foundation
import UIKit

/**
 * System Authorization Page: ASWebAuthenticationSession opens the website login page, captures the redirect protocol, and returns it to the original state.
 *
 * No temporary session required: Google accounts logged in in Safari can reuse the session with the website. The parsing and comparison of the redirect fragment are done in JS.
 * There are only three possible outcomes: retrieval of the back jump, user closure (nil), or system refusal to open (error).
 * Only one session is retained at a time: the old session is canceled when the new process starts, and the old session ends with "User Closed".
 */
final class BrowserSignIn: NSObject, ASWebAuthenticationPresentationContextProviding {
  private var session: ASWebAuthenticationSession?

  /** Must be called on the main thread; completion is also called back on the main thread. */
  func start(url: URL, callbackScheme: String, completion: @escaping (Result<String?, Error>) -> Void) {
    session?.cancel()
    var created: ASWebAuthenticationSession?
    let finish: (URL?, Error?) -> Void = { [weak self] callbackURL, error in
      DispatchQueue.main.async {
        if let self, self.session === created { self.session = nil }
        if let callbackURL {
          completion(.success(callbackURL.absoluteString))
        } else if let error = error as? ASWebAuthenticationSessionError, error.code == .canceledLogin {
          completion(.success(nil))
        } else {
          completion(.failure(error ?? NSError(domain: "PressayBrowserSignIn", code: 2)))
        }
      }
    }
    if #available(iOS 17.4, *) {
      created = ASWebAuthenticationSession(url: url, callback: .customScheme(callbackScheme), completionHandler: finish)
    } else {
      created = ASWebAuthenticationSession(url: url, callbackURLScheme: callbackScheme, completionHandler: finish)
    }
    guard let next = created else { return }
    next.presentationContextProvider = self
    next.prefersEphemeralWebBrowserSession = false
    session = next
    if !next.start() {
      session = nil
      completion(.failure(NSError(domain: "PressayBrowserSignIn", code: 3)))
    }
  }

  func presentationAnchor(for session: ASWebAuthenticationSession) -> ASPresentationAnchor {
    let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
    let scene = scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    if let window = scene?.windows.first(where: \.isKeyWindow) ?? scene?.windows.first { return window }
    if let scene { return UIWindow(windowScene: scene) }
    return ASPresentationAnchor()
  }
}
