#include <jni.h>
#include <stdint.h>
#include "recording.h"
JNIEXPORT jlong JNICALL Java_com_deepflywheel_pressay_audio_RecordingCodec_open(JNIEnv *env,
                                                                                jobject self,
                                                                                jstring path) {
  const char *text = path ? (*env)->GetStringUTFChars(env, path, NULL) : NULL;
  if (path && !text)
    return 0;
  void *enc = pressay_recording_open(text);
  if (path)
    (*env)->ReleaseStringUTFChars(env, path, text);
  return (jlong)(intptr_t)enc;
}
JNIEXPORT jint JNICALL Java_com_deepflywheel_pressay_audio_RecordingCodec_write(
    JNIEnv *env, jobject self, jlong handle, jbyteArray bytes, jint count) {
  jbyte *data = (*env)->GetByteArrayElements(env, bytes, NULL);
  int result =
      count < 0 || count > (*env)->GetArrayLength(env, bytes) || count % 2
          ? -1
          : pressay_recording_write((void *)(intptr_t)handle, (const int16_t *)data, count / 2);
  (*env)->ReleaseByteArrayElements(env, bytes, data, JNI_ABORT);
  return result;
}
JNIEXPORT jint JNICALL Java_com_deepflywheel_pressay_audio_RecordingCodec_close(JNIEnv *env,
                                                                                jobject self,
                                                                                jlong handle) {
  return pressay_recording_close((void *)(intptr_t)handle);
}

JNIEXPORT jbyteArray JNICALL Java_com_deepflywheel_pressay_audio_RecordingCodec_finishMemory(
    JNIEnv *env, jobject self, jlong handle) {
  size_t length = 0;
  unsigned char *data = pressay_recording_finish_memory((void *)(intptr_t)handle, &length);
  if (!data)
    return NULL;
  jbyteArray bytes = (*env)->NewByteArray(env, (jsize)length);
  if (bytes)
    (*env)->SetByteArrayRegion(env, bytes, 0, (jsize)length, (const jbyte *)data);
  pressay_recording_free(data);
  return bytes;
}

JNIEXPORT jint JNICALL Java_com_deepflywheel_pressay_audio_RecordingCodec_samples(JNIEnv *env,
                                                                                  jobject self,
                                                                                  jstring path) {
  const char *text = (*env)->GetStringUTFChars(env, path, NULL);
  int result = pressay_recording_sample_count(text);
  (*env)->ReleaseStringUTFChars(env, path, text);
  return result;
}

JNIEXPORT jlong JNICALL Java_com_deepflywheel_pressay_audio_RecordingCodec_opusOpen(JNIEnv *env,
                                                                                    jobject self) {
  return (jlong)(intptr_t)pressay_opus_open();
}
JNIEXPORT jint JNICALL Java_com_deepflywheel_pressay_audio_RecordingCodec_opusWrite(
    JNIEnv *env, jobject self, jlong handle, jbyteArray bytes) {
  const jsize length = (*env)->GetArrayLength(env, bytes);
  if (!handle || length <= 0 || length % 2)
    return -1;
  jbyte *data = (*env)->GetByteArrayElements(env, bytes, NULL);
  if (!data)
    return -1;
  int result = pressay_opus_write((void *)(intptr_t)handle, (const int16_t *)data, length / 2);
  (*env)->ReleaseByteArrayElements(env, bytes, data, JNI_ABORT);
  return result;
}
JNIEXPORT jbyteArray JNICALL Java_com_deepflywheel_pressay_audio_RecordingCodec_opusPage(
    JNIEnv *env, jobject self, jlong handle) {
  unsigned char *page = NULL;
  int length = 0;
  int result = pressay_opus_page((void *)(intptr_t)handle, &page, &length);
  if (result < 0 || length < 0 || length > 65536) {
    (*env)->ThrowNew(env, (*env)->FindClass(env, "java/lang/IllegalStateException"),
                     "audio_encoding_failed");
    return NULL;
  }
  if (!result)
    return NULL;
  jbyteArray bytes = (*env)->NewByteArray(env, length);
  if (bytes)
    (*env)->SetByteArrayRegion(env, bytes, 0, length, (const jbyte *)page);
  return bytes;
}
JNIEXPORT jint JNICALL Java_com_deepflywheel_pressay_audio_RecordingCodec_opusFinish(JNIEnv *env,
                                                                                     jobject self,
                                                                                     jlong handle) {
  return pressay_opus_finish((void *)(intptr_t)handle);
}
JNIEXPORT void JNICALL Java_com_deepflywheel_pressay_audio_RecordingCodec_opusFree(JNIEnv *env,
                                                                                   jobject self,
                                                                                   jlong handle) {
  pressay_opus_free((void *)(intptr_t)handle);
}
