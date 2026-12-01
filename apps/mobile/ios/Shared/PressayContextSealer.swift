import CryptoKit
import Foundation
import Security

/**
 * Oral context sealed: RSA-OAEP-SHA256 (MGF1 also SHA-256) encapsulates the one-time AES-256-GCM key, with zero IVs paired only with this new key.
 * The envelope format is consistent with Android `crypto/ContextEnvelope.hpp` field by field, and the server uses the same private key to decrypt it; only the system's Security and CryptoKit are used.
 * No third-party OpenSSL links are allowed within the iOS package (App Review requires third-party SDKs). If any step fails, return nil; the caller should handle the situation accordingly.
 */
@objc(PressayContextSealer)
final class PressayContextSealer: NSObject {
  @objc static func seal(_ context: Data, publicKey pem: String) -> String? {
    guard !context.isEmpty, context.count <= 450_000, let key = rsaPublicKey(pem),
          SecKeyGetBlockSize(key) == 384,
          SecKeyIsAlgorithmSupported(key, .encrypt, .rsaEncryptionOAEPSHA256) else { return nil }
    let symmetric = SymmetricKey(size: .bits256)
    let raw = symmetric.withUnsafeBytes { Data($0) }
    var error: Unmanaged<CFError>?
    guard let wrapped = SecKeyCreateEncryptedData(key, .rsaEncryptionOAEPSHA256, raw as CFData, &error) as Data?,
          wrapped.count == 384,
          let nonce = try? AES.GCM.Nonce(data: Data(count: 12)),
          let box = try? AES.GCM.seal(context, using: symmetric, nonce: nonce) else { return nil }
    let data = box.ciphertext + box.tag
    return #"{"_encrypted":true,"_v":1,"_type":"json","_key":""# + wrapped.base64EncodedString() +
      #"","_data":""# + data.base64EncodedString() + #""}"#
  }

  /** Accept SPKI (BEGIN PUBLIC KEY) or PKCS#1 (BEGIN RSA PUBLIC KEY) in PEM format; Security only recognizes PKCS#1 DER format. */
  static func rsaPublicKey(_ pem: String) -> SecKey? {
    let body = pem.split(whereSeparator: \.isNewline).filter { !$0.hasPrefix("-----") }.joined()
    guard var der = Data(base64Encoded: body), !der.isEmpty else { return nil }
    if pem.contains("BEGIN PUBLIC KEY") {
      guard let inner = spkiPublicKey(der) else { return nil }
      der = inner
    }
    let attributes: [CFString: Any] = [kSecAttrKeyType: kSecAttrKeyTypeRSA, kSecAttrKeyClass: kSecAttrKeyClassPublic]
    return SecKeyCreateWithData(der as CFData, attributes as CFDictionary, nil)
  }

  /** SubjectPublicKeyInfo ::= SEQUENCE { SEQUENCE { rsaEncryption OID, NULL }, BIT STRING { 0x00, RSAPublicKey } }。 */
  static func spkiPublicKey(_ der: Data) -> Data? {
    let bytes = [UInt8](der)
    var index = 0
    func header(_ tag: UInt8) -> Int? {
      guard index < bytes.count, bytes[index] == tag else { return nil }
      index += 1
      guard index < bytes.count else { return nil }
      var length = Int(bytes[index]); index += 1
      if length & 0x80 != 0 {
        let count = length & 0x7f
        guard count > 0, count <= 4, index + count <= bytes.count else { return nil }
        length = 0
        for _ in 0 ..< count { length = (length << 8) | Int(bytes[index]); index += 1 }
      }
      return index + length <= bytes.count ? length : nil
    }
    let rsaOid: [UInt8] = [0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01]
    guard header(0x30) != nil, let algorithm = header(0x30) else { return nil }
    let algorithmEnd = index + algorithm
    guard algorithmEnd <= bytes.count, Array(bytes[index ..< min(index + rsaOid.count, bytes.count)]) == rsaOid else { return nil }
    index = algorithmEnd
    guard let bits = header(0x03), bits > 1, bytes[index] == 0x00 else { return nil }
    return Data(bytes[(index + 1) ..< (index + bits)])
  }
}

/** The free function names used in the account library migration are retained; the test targets are intercepted by the same name substitute and are not included in this document. */
func PressaySealContext(_ context: Data, _ key: String) -> String? {
  PressayContextSealer.seal(context, publicKey: key)
}
