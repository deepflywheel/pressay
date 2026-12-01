#pragma once

// The native keyboard directly calls the ncrypto backend of react-native-quick-crypto, eliminating
// the need to wait across JS threads.
#ifdef __APPLE__
#include "quickcrypto_openssl_prefix.h"
#endif
#define NCRYPTO_EVP_ONLY 1
#include "ncrypto.h"
#include <array>
#include <string>
#include <vector>

namespace pressay {
inline std::string base64(const unsigned char *bytes, size_t count) {
  std::string output(4 * ((count + 2) / 3) + 1, '\0');
  const int length = EVP_EncodeBlock(reinterpret_cast<unsigned char *>(output.data()), bytes,
                                     static_cast<int>(count));
  output.resize(length);
  return output;
}

// Empty string indicates discarding this proof. The ciphertext is only constructed if all
// operations are successful.
inline std::string sealContext(const std::string &pem, const unsigned char *json, size_t size) {
  if (pem.empty() || !size || size > 450000)
    return {};
  const auto pub = ncrypto::EVPKeyPointer::TryParsePublicKeyPEM(
      {reinterpret_cast<const unsigned char *>(pem.data()), pem.size()});
  if (!pub || pub.value.id() != EVP_PKEY_RSA || pub.value.bits() != 3072)
    return {};

  auto key = ncrypto::DataPointer::SecureAlloc(32);
  if (!key || !ncrypto::CSPRNG(key.get(), key.size()))
    return {};
  const ncrypto::Rsa::CipherParams oaep{
      RSA_PKCS1_OAEP_PADDING, ncrypto::Digest::SHA256, ncrypto::Digest::SHA256, {}};
  auto wrapped = ncrypto::Rsa::encrypt(pub.value, oaep, {key.get(), key.size()});
  if (!wrapped || wrapped.size() != 384)
    return {};

  const std::array<unsigned char, 12> iv{};
  std::vector<unsigned char> data(size + 16);
  auto aes = ncrypto::CipherCtxPointer::New();
  int written = 0, finalLength = 0;
  if (!aes || !aes.init(ncrypto::Cipher::AES_256_GCM, true, key.get<unsigned char>(), iv.data()) ||
      !aes.update({json, size}, data.data(), &written) ||
      !aes.update({}, data.data() + written, &finalLength, true) ||
      !aes.getAeadTag(16, data.data() + written + finalLength))
    return {};
  return R"({"_encrypted":true,"_v":1,"_type":"json","_key":")" +
         base64(wrapped.get<unsigned char>(), wrapped.size()) + R"(","_data":")" +
         base64(data.data(), written + finalLength + 16) + R"("})";
}
} // namespace pressay
