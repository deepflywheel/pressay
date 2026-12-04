#include "PressayRecordings.h"

#include <vector>

extern "C" {
#include "recording.h"
}

namespace rnoh {
namespace {

using facebook::jsi::Function;
using facebook::jsi::Runtime;
using facebook::jsi::String;
using facebook::jsi::Value;

constexpr char kAlphabet[] = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

std::string encodeBase64(const unsigned char *data, size_t length) {
  std::string out;
  out.reserve((length + 2) / 3 * 4);
  for (size_t i = 0; i < length; i += 3) {
    uint32_t chunk = data[i] << 16;
    if (i + 1 < length)
      chunk |= data[i + 1] << 8;
    if (i + 2 < length)
      chunk |= data[i + 2];
    out.push_back(kAlphabet[(chunk >> 18) & 63]);
    out.push_back(kAlphabet[(chunk >> 12) & 63]);
    out.push_back(i + 1 < length ? kAlphabet[(chunk >> 6) & 63] : '=');
    out.push_back(i + 2 < length ? kAlphabet[chunk & 63] : '=');
  }
  return out;
}

bool decodeBase64(const std::string &in, std::vector<unsigned char> &out) {
  int8_t table[256];
  std::fill(std::begin(table), std::end(table), -1);
  for (int i = 0; i < 64; i++)
    table[static_cast<unsigned char>(kAlphabet[i])] = static_cast<int8_t>(i);
  uint32_t buffer = 0;
  int bits = 0;
  for (char c : in) {
    if (c == '=')
      break;
    int8_t v = table[static_cast<unsigned char>(c)];
    if (v < 0)
      return false;
    buffer = (buffer << 6) | static_cast<uint32_t>(v);
    bits += 6;
    if (bits >= 8) {
      bits -= 8;
      out.push_back(static_cast<unsigned char>((buffer >> bits) & 0xFF));
    }
  }
  return true;
}

/** Drains all Ogg pages the encoder has produced and concatenates them into one byte run. */
bool drainPages(void *encoder, std::vector<unsigned char> &out) {
  unsigned char *page = nullptr;
  int length = 0;
  int status;
  while ((status = pressay_opus_page(encoder, &page, &length)) > 0) {
    out.insert(out.end(), page, page + length);
  }
  return status == 0;
}

Value resolved(Runtime &rt, Value value) {
  auto promise = rt.global().getPropertyAsObject(rt, "Promise");
  return promise.getPropertyAsFunction(rt, "resolve").callWithThis(rt, promise, std::move(value));
}

Value rejected(Runtime &rt, const char *code) {
  auto promise = rt.global().getPropertyAsObject(rt, "Promise");
  auto error = rt.global()
                   .getPropertyAsFunction(rt, "Error")
                   .callAsConstructor(rt, String::createFromAscii(rt, "Recording unavailable"));
  error.asObject(rt).setProperty(rt, "code", String::createFromAscii(rt, code));
  return promise.getPropertyAsFunction(rt, "reject").callWithThis(rt, promise, std::move(error));
}

std::string argString(Runtime &rt, const Value *args, size_t count, size_t index) {
  return index < count && args[index].isString() ? args[index].getString(rt).utf8(rt)
                                                 : std::string();
}

} // namespace

PressayRecordings::PressayRecordings(std::shared_ptr<facebook::react::CallInvoker> jsInvoker)
    : facebook::react::TurboModule("PressayRecordings", std::move(jsInvoker)) {
  // The method table only accepts capture-less function pointers: the instance is recovered from
  // the TurboModule& argument.
  methodMap_["openOpus"] =
      MethodMetadata{0, [](Runtime &rt, TurboModule &module, const Value *, size_t) {
                       return static_cast<PressayRecordings &>(module).openOpus(rt);
                     }};
  methodMap_["writeOpus"] =
      MethodMetadata{2, [](Runtime &rt, TurboModule &module, const Value *args, size_t count) {
                       return static_cast<PressayRecordings &>(module).writeOpus(
                           rt, argString(rt, args, count, 0), argString(rt, args, count, 1));
                     }};
  methodMap_["finishOpus"] =
      MethodMetadata{1, [](Runtime &rt, TurboModule &module, const Value *args, size_t count) {
                       return static_cast<PressayRecordings &>(module).finishOpus(
                           rt, argString(rt, args, count, 0));
                     }};
  methodMap_["freeOpus"] =
      MethodMetadata{1, [](Runtime &rt, TurboModule &module, const Value *args, size_t count) {
                       return Value(static_cast<PressayRecordings &>(module).freeOpus(
                           argString(rt, args, count, 0)));
                     }};
  // Local recording retention is not implemented yet: begin resolves false (no fallback), the list
  // is empty, and everything else is "unavailable".
  for (const char *name : {"begin", "beginTransient"}) {
    methodMap_[name] = MethodMetadata{3, [](Runtime &rt, TurboModule &, const Value *, size_t) {
                                        return resolved(rt, Value(false));
                                      }};
  }
  methodMap_["discardTransient"] =
      MethodMetadata{1, [](Runtime &rt, TurboModule &, const Value *, size_t) {
                       return resolved(rt, Value::undefined());
                     }};
  methodMap_["cancel"] = MethodMetadata{1, [](Runtime &rt, TurboModule &, const Value *, size_t) {
                                          return resolved(rt, Value::undefined());
                                        }};
  methodMap_["remove"] = MethodMetadata{1, [](Runtime &rt, TurboModule &, const Value *, size_t) {
                                          return resolved(rt, Value::undefined());
                                        }};
  methodMap_["seal"] = MethodMetadata{2, [](Runtime &rt, TurboModule &, const Value *, size_t) {
                                        return resolved(rt, Value::null());
                                      }};
  methodMap_["list"] = MethodMetadata{0, [](Runtime &rt, TurboModule &, const Value *, size_t) {
                                        return resolved(rt, String::createFromAscii(rt, "[]"));
                                      }};
  for (const char *name : {"update", "upload", "audioBytes", "uploadFeedback"}) {
    methodMap_[name] = MethodMetadata{5, [](Runtime &rt, TurboModule &, const Value *, size_t) {
                                        return rejected(rt, "file_rejected");
                                      }};
  }
}

PressayRecordings::~PressayRecordings() {
  std::lock_guard<std::mutex> lock(mutex_);
  for (auto &entry : encoders_)
    pressay_opus_free(entry.second);
  encoders_.clear();
}

Value PressayRecordings::openOpus(Runtime &rt) {
  void *encoder = pressay_opus_open();
  if (encoder == nullptr)
    return Value::null();
  std::lock_guard<std::mutex> lock(mutex_);
  std::string id = "opus-" + std::to_string(nextId_++);
  encoders_[id] = encoder;
  return String::createFromUtf8(rt, id);
}

Value PressayRecordings::writeOpus(Runtime &rt, const std::string &id, const std::string &base64) {
  std::lock_guard<std::mutex> lock(mutex_);
  auto found = encoders_.find(id);
  if (found == encoders_.end())
    return Value::null();
  std::vector<unsigned char> pcm;
  if (!decodeBase64(base64, pcm) || pcm.size() % 2 != 0)
    return Value::null();
  if (!pcm.empty() &&
      pressay_opus_write(found->second, reinterpret_cast<const int16_t *>(pcm.data()),
                         static_cast<int>(pcm.size() / 2)) != 0) {
    return Value::null();
  }
  std::vector<unsigned char> pages;
  if (!drainPages(found->second, pages))
    return Value::null();
  return String::createFromAscii(rt, encodeBase64(pages.data(), pages.size()));
}

Value PressayRecordings::finishOpus(Runtime &rt, const std::string &id) {
  std::lock_guard<std::mutex> lock(mutex_);
  auto found = encoders_.find(id);
  if (found == encoders_.end())
    return Value::null();
  std::vector<unsigned char> pages;
  if (pressay_opus_finish(found->second) != 0 || !drainPages(found->second, pages))
    return Value::null();
  return String::createFromAscii(rt, encodeBase64(pages.data(), pages.size()));
}

bool PressayRecordings::freeOpus(const std::string &id) {
  std::lock_guard<std::mutex> lock(mutex_);
  auto found = encoders_.find(id);
  if (found == encoders_.end())
    return false;
  pressay_opus_free(found->second);
  encoders_.erase(found);
  return true;
}

} // namespace rnoh
