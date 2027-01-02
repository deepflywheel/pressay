#pragma once
#include "pressay_word_count.h"
#include <vector>

// Both the host and the IME pass JS strings, including embedded NULs.
inline napi_value CountWords(napi_env env, napi_callback_info info) {
  size_t argc = 1, length = 0, copied = 0;
  napi_value text, result;
  if (napi_get_cb_info(env, info, &argc, &text, nullptr, nullptr) == napi_ok &&
      argc == 1 && napi_get_value_string_utf16(env, text, nullptr, 0, &length) == napi_ok &&
      length <= INT32_MAX) {
    std::vector<char16_t> units(length + 1);
    if (napi_get_value_string_utf16(env, text, units.data(), units.size(), &copied) == napi_ok &&
        copied == length) {
      const auto count = pressay_count_words(reinterpret_cast<const uint16_t *>(units.data()),
                                            static_cast<int32_t>(length));
      if (count >= 0 && napi_create_int32(env, count, &result) == napi_ok) return result;
    }
  }
  napi_throw_error(env, nullptr, "word_count_failed");
  return nullptr;
}
