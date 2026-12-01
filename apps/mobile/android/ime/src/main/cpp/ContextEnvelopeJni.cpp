#include "ContextEnvelope.hpp"
#include <jni.h>

extern "C" JNIEXPORT jstring JNICALL Java_com_deepflywheel_pressay_PressayContextEnvelope_seal(
    JNIEnv *env, jobject, jstring publicKey, jbyteArray json) {
  const char *chars = env->GetStringUTFChars(publicKey, nullptr);
  if (!chars)
    return nullptr;
  std::string pem(chars);
  env->ReleaseStringUTFChars(publicKey, chars);
  std::vector<unsigned char> bytes(env->GetArrayLength(json));
  env->GetByteArrayRegion(json, 0, bytes.size(), reinterpret_cast<jbyte *>(bytes.data()));
  if (env->ExceptionCheck())
    return nullptr;
  const auto sealed = pressay::sealContext(pem, bytes.data(), bytes.size());
  return sealed.empty() ? nullptr : env->NewStringUTF(sealed.c_str());
}
