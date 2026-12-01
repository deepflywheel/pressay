// Librime Session Core's JNI Shell (the product behavior
// Method Engine]): Only performs type conversion.
//
// Snapshot is provided in UTF-8 byte array to Kotlin: NewStringUTF requires Modified UTF-8. The
// candidates are... Extended Chinese characters (four-byte UTF-8) will be rejected or truncated.

#include <jni.h>

#include <string>

#include "PressayRime.h"

using pressay::ime::Session;
using pressay::ime::Snapshot;

namespace {

std::string Utf8(JNIEnv *env, jstring value) {
  if (value == nullptr)
    return {};
  const char *chars = env->GetStringUTFChars(value, nullptr);
  std::string out = chars == nullptr ? std::string() : std::string(chars);
  if (chars != nullptr)
    env->ReleaseStringUTFChars(value, chars);
  return out;
}

jbyteArray Wire(JNIEnv *env, const Snapshot &snapshot) {
  const std::string json = snapshot.toJson();
  jbyteArray bytes = env->NewByteArray(static_cast<jsize>(json.size()));
  if (bytes != nullptr) {
    env->SetByteArrayRegion(bytes, 0, static_cast<jsize>(json.size()),
                            reinterpret_cast<const jbyte *>(json.data()));
  }
  return bytes;
}

Session *From(jlong handle) { return reinterpret_cast<Session *>(handle); }

} // namespace

#define PRESSAY_RIME(name) Java_com_deepflywheel_pressay_ime_PressayRime_##name

extern "C" {

JNIEXPORT jboolean JNICALL PRESSAY_RIME(nativeInitialize)(JNIEnv *env, jclass, jstring shared,
                                                          jstring user) {
  return Session::initialize(Utf8(env, shared), Utf8(env, user)) ? JNI_TRUE : JNI_FALSE;
}

JNIEXPORT jlong JNICALL PRESSAY_RIME(nativeOpen)(JNIEnv *env, jclass, jstring schema) {
  return reinterpret_cast<jlong>(new Session(Utf8(env, schema)));
}

JNIEXPORT void JNICALL PRESSAY_RIME(nativeClose)(JNIEnv *, jclass, jlong handle) {
  delete From(handle);
}

JNIEXPORT jbyteArray JNICALL PRESSAY_RIME(nativeSnapshot)(JNIEnv *env, jclass, jlong handle) {
  return Wire(env, From(handle)->snapshot());
}

JNIEXPORT jbyteArray JNICALL PRESSAY_RIME(nativeType)(JNIEnv *env, jclass, jlong handle,
                                                      jchar letter) {
  return Wire(env, From(handle)->type(letter < 0x80 ? static_cast<char>(letter) : '\0'));
}

JNIEXPORT jbyteArray JNICALL PRESSAY_RIME(nativeBackspace)(JNIEnv *env, jclass, jlong handle) {
  return Wire(env, From(handle)->backspace());
}

JNIEXPORT jbyteArray JNICALL PRESSAY_RIME(nativeConfirm)(JNIEnv *env, jclass, jlong handle) {
  return Wire(env, From(handle)->confirm());
}

JNIEXPORT jbyteArray JNICALL PRESSAY_RIME(nativeSelect)(JNIEnv *env, jclass, jlong handle,
                                                        jint index) {
  return Wire(env, From(handle)->select(index));
}

JNIEXPORT jbyteArray JNICALL PRESSAY_RIME(nativeCommitRaw)(JNIEnv *env, jclass, jlong handle) {
  return Wire(env, From(handle)->commitRaw());
}

JNIEXPORT jbyteArray JNICALL PRESSAY_RIME(nativeChangePage)(JNIEnv *env, jclass, jlong handle,
                                                            jboolean backward) {
  return Wire(env, From(handle)->changePage(backward == JNI_TRUE));
}

JNIEXPORT jbyteArray JNICALL PRESSAY_RIME(nativeClear)(JNIEnv *env, jclass, jlong handle) {
  return Wire(env, From(handle)->clear());
}

} // extern "C"
