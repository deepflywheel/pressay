#include <jni.h>

#include "pressay_word_count.h"

extern "C" JNIEXPORT jint JNICALL
Java_com_deepflywheel_pressay_PressayWordCount_countNative(JNIEnv *env, jobject, jstring text) {
  const jsize length = env->GetStringLength(text);
  if (!length)
    return 0;
  const jchar *input = env->GetStringChars(text, nullptr);
  if (!input)
    return -1; // The JVM has recorded an exception.
  const int32_t result = pressay_count_words(input, length);
  env->ReleaseStringChars(text, input);
  return result;
}
