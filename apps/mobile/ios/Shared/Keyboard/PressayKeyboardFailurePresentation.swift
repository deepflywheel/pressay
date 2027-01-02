import Foundation

/**
 * Failure to extend keyboard: Contract action → Localized copy key.
 *
 * Branch by action, not by code: The code will be added, and the action is a closed set.
 * The authentication request for the keyboard is automatically renewed by the server; once it expires, only the host app can log in again.
 * Therefore, both `reauth` and `wait_quota` can only redirect the user back to the host app, rather than retrying locally or failing silently.
 *
 * Storing in Shared instead of controller allows for XCTest coverage:
 * `reauth` This is the only exit for failed sessions after the keyboard is released. If it is misconfigured, users will be stuck on a silent keyboard.
 */
enum PressayKeyboardFailurePresentation {
  /// Action → Copywriting key; Connection interrupted (no action). Only the "Original text retained" prompt in the bottom bar is displayed, no additional panel pops up.
  static func rewriteKey(for action: PressayClientAction?) -> String? {
    guard let action else { return nil }
    switch action {
    case .reauth: return "session_refresh"
    case .wait_quota: return "quota_open_app"
    case .retry_later: return "error_retry_later"
    case .reread_then_retry: return "error_reread_then_retry"
    case .fix_input: return "error_fix_input"
    case .restart_flow: return "error_restart_flow"
    case .report_defect: return "error_report_defect"
    case .give_up: return "error_give_up"
    case .update_client: return "error_update_client"
    }
  }
}
