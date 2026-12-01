import CryptoKit
import Foundation
import Security

/**
 * Secret for website login handover PKCE.
 *
 * Hermes does not have Web Crypto: The verifier and flow ID use the platform's CSPRNG, and the challenge uses CryptoKit SHA-256.
 * The encoding is consistent with RFC 7636 S256. Secrets are only stored in the JS memory and not saved in the native environment.
 */
enum BrowserSignInSecrets {
  struct Proof: Equatable {
    let verifier: String
    let challenge: String
    let flowId: String
  }

  static func make() throws -> Proof {
    let verifier = try randomSecret()
    return Proof(verifier: verifier, challenge: challenge(for: verifier), flowId: try randomSecret())
  }

  /** BASE64URL(SHA256(ASCII(verifier))), without padding. */
  static func challenge(for verifier: String) -> String {
    base64url(Data(SHA256.hash(data: Data(verifier.utf8))))
  }

  /** The 32-byte random number is encoded as a 43-bit base64url, consistent with the server `^[A-Za-z0-9_-]{43}$`. */
  static func randomSecret() throws -> String {
    var bytes = [UInt8](repeating: 0, count: 32)
    guard SecRandomCopyBytes(kSecRandomDefault, bytes.count, &bytes) == errSecSuccess else {
      throw NSError(domain: "PressayBrowserSignIn", code: 1)
    }
    return base64url(Data(bytes))
  }

  static func base64url(_ data: Data) -> String {
    data.base64EncodedString()
      .replacingOccurrences(of: "+", with: "-")
      .replacingOccurrences(of: "/", with: "_")
      .replacingOccurrences(of: "=", with: "")
  }
}
