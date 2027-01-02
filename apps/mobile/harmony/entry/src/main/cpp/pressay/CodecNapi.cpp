// Real-time Ogg/Opus encoding (NAPI) for the input method extension: a process without an RN
// runtime calls the same C implementation in apps/mobile/audio/codec directly from ArkTS. Handles
// are integer IDs; every failure returns null and never throws native exception text.
#include <napi/native_api.h>

#include "CaptureStream.h"
#include "WordCountNapi.h"
#include <cstdint>
#include <map>
#include <mutex>
#include <vector>

extern "C" {
#include "recording.h"
}

namespace {

std::mutex gMutex;
std::map<int64_t, void *> gEncoders;
int64_t gNextHandle = 1;

napi_value nullValue(napi_env env) {
  napi_value value;
  napi_get_null(env, &value);
  return value;
}

void *encoderFor(napi_env env, napi_value arg, int64_t *handle) {
  if (napi_get_value_int64(env, arg, handle) != napi_ok)
    return nullptr;
  auto found = gEncoders.find(*handle);
  return found == gEncoders.end() ? nullptr : found->second;
}

bool drainPages(void *encoder, std::vector<uint8_t> &out) {
  unsigned char *page = nullptr;
  int length = 0;
  int status;
  while ((status = pressay_opus_page(encoder, &page, &length)) > 0)
    out.insert(out.end(), page, page + length);
  return status == 0;
}

napi_value toArrayBuffer(napi_env env, const std::vector<uint8_t> &bytes) {
  void *data = nullptr;
  napi_value buffer;
  if (napi_create_arraybuffer(env, bytes.size(), &data, &buffer) != napi_ok)
    return nullValue(env);
  if (!bytes.empty())
    std::copy(bytes.begin(), bytes.end(), static_cast<uint8_t *>(data));
  return buffer;
}

napi_value Open(napi_env env, napi_callback_info) {
  void *encoder = pressay_opus_open();
  if (encoder == nullptr)
    return nullValue(env);
  std::lock_guard<std::mutex> lock(gMutex);
  int64_t handle = gNextHandle++;
  gEncoders[handle] = encoder;
  napi_value result;
  napi_create_int64(env, handle, &result);
  return result;
}

/** write(handle, pcm: ArrayBuffer of s16le mono 16kHz) => the Ogg pages produced by this call (may
 * be empty) or null. */
napi_value Write(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 2)
    return nullValue(env);
  std::lock_guard<std::mutex> lock(gMutex);
  int64_t handle = 0;
  void *encoder = encoderFor(env, args[0], &handle);
  if (encoder == nullptr)
    return nullValue(env);
  void *data = nullptr;
  size_t length = 0;
  if (napi_get_arraybuffer_info(env, args[1], &data, &length) != napi_ok || length % 2 != 0)
    return nullValue(env);
  if (length > 0 && pressay_opus_write(encoder, static_cast<const int16_t *>(data),
                                       static_cast<int>(length / 2)) != 0) {
    return nullValue(env);
  }
  std::vector<uint8_t> pages;
  if (!drainPages(encoder, pages))
    return nullValue(env);
  return toArrayBuffer(env, pages);
}

napi_value Finish(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  if (argc < 1)
    return nullValue(env);
  std::lock_guard<std::mutex> lock(gMutex);
  int64_t handle = 0;
  void *encoder = encoderFor(env, args[0], &handle);
  if (encoder == nullptr)
    return nullValue(env);
  std::vector<uint8_t> pages;
  if (pressay_opus_finish(encoder) != 0 || !drainPages(encoder, pages))
    return nullValue(env);
  return toArrayBuffer(env, pages);
}

napi_value Free(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value args[1];
  napi_get_cb_info(env, info, &argc, args, nullptr, nullptr);
  bool freed = false;
  if (argc >= 1) {
    std::lock_guard<std::mutex> lock(gMutex);
    int64_t handle = 0;
    void *encoder = encoderFor(env, args[0], &handle);
    if (encoder != nullptr) {
      pressay_opus_free(encoder);
      gEncoders.erase(handle);
      freed = true;
    }
  }
  napi_value result;
  napi_get_boolean(env, freed, &result);
  return result;
}

std::map<int64_t, CaptureStream> streams;

napi_value StreamOpen(napi_env env, napi_callback_info info) {
  size_t argc = 2, length = 0;
  napi_value args[2], result;
  char id[66];
  bool reader;
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc != 2 ||
      napi_get_value_string_utf8(env, args[0], id, sizeof(id), &length) != napi_ok ||
      napi_get_value_bool(env, args[1], &reader) != napi_ok)
    return nullValue(env);
  std::lock_guard<std::mutex> lock(gMutex);
  auto key = gNextHandle++;
  if (!streams[key].openRun(std::string(id, length), reader)) {
    streams.erase(key);
    return nullValue(env);
  }
  napi_create_int64(env, key, &result);
  return result;
}

template <int operation> napi_value StreamCall(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value args[2], result;
  int64_t key;
  if (napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) != napi_ok || argc < 1 ||
      napi_get_value_int64(env, args[0], &key) != napi_ok)
    return nullValue(env);
  std::lock_guard<std::mutex> lock(gMutex);
  auto it = streams.find(key);
  if (it == streams.end())
    return nullValue(env);
  if (operation == 0) {
    streams.erase(it);
    return nullValue(env);
  }
  if (operation == 1) {
    void *data = nullptr;
    size_t length = 0;
    if (argc < 2 || napi_get_arraybuffer_info(env, args[1], &data, &length) != napi_ok)
      return nullValue(env);
    int queued = it->second.push(static_cast<unsigned char *>(data), length);
    if (queued < 0)
      return nullValue(env);
    napi_create_int32(env, queued, &result);
    return result;
  }
  std::vector<uint8_t> bytes(32000);
  int size = it->second.pull(bytes.data(), bytes.size());
  if (size < 0)
    return nullValue(env);
  bytes.resize(size);
  return toArrayBuffer(env, bytes);
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor descriptors[] = {
      {"countWords", nullptr, CountWords, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"streamOpen", nullptr, StreamOpen, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"streamClose", nullptr, StreamCall<0>, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"streamPush", nullptr, StreamCall<1>, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"streamPull", nullptr, StreamCall<2>, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"open", nullptr, Open, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"write", nullptr, Write, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"finish", nullptr, Finish, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"free", nullptr, Free, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(descriptors) / sizeof(descriptors[0]), descriptors);
  return exports;
}

napi_module gModule = {
    .nm_version = 1,
    .nm_flags = 0,
    .nm_filename = nullptr,
    .nm_register_func = Init,
    .nm_modname = "pressay_codec",
    .nm_priv = nullptr,
    .reserved = {0},
};

} // namespace

extern "C" __attribute__((constructor)) void RegisterPressayCodecModule() {
  napi_module_register(&gModule);
}
