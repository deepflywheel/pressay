// HarmonyOS shell of the librime session core (counterpart of Android PressayRimeJni.cpp): type
// conversion only. Every judgment lives in apps/mobile/ime/cpp/PressayRime.cpp. Handles are
// integer IDs; snapshot calls return the core's JSON line, or null for an unknown handle.
#include <napi/native_api.h>

#include <cstdint>
#include <map>
#include <memory>
#include <mutex>
#include <string>

#include "PressayRime.h"

using pressay::ime::Session;
using pressay::ime::Snapshot;

namespace {

std::mutex gMutex;
std::map<int64_t, std::unique_ptr<Session>> gSessions;
int64_t gNextHandle = 1;

napi_value nullValue(napi_env env) {
  napi_value value;
  napi_get_null(env, &value);
  return value;
}

bool readArgs(napi_env env, napi_callback_info info, size_t expected, napi_value *args) {
  size_t argc = expected;
  return napi_get_cb_info(env, info, &argc, args, nullptr, nullptr) == napi_ok && argc >= expected;
}

std::string readString(napi_env env, napi_value value) {
  size_t length = 0;
  if (napi_get_value_string_utf8(env, value, nullptr, 0, &length) != napi_ok)
    return {};
  std::string out(length, '\0');
  napi_get_value_string_utf8(env, value, out.data(), length + 1, &length);
  out.resize(length);
  return out;
}

napi_value wire(napi_env env, const Snapshot &snapshot) {
  const std::string json = snapshot.toJson();
  napi_value result;
  napi_create_string_utf8(env, json.data(), json.size(), &result);
  return result;
}

/// Runs `call` on the session named by the first argument; null when the handle is unknown.
template <typename Call>
napi_value withSession(napi_env env, napi_callback_info info, size_t argc, Call call) {
  napi_value args[2] = {nullptr, nullptr};
  if (!readArgs(env, info, argc, args))
    return nullValue(env);
  int64_t handle = 0;
  if (napi_get_value_int64(env, args[0], &handle) != napi_ok)
    return nullValue(env);
  std::lock_guard<std::mutex> lock(gMutex);
  auto found = gSessions.find(handle);
  if (found == gSessions.end())
    return nullValue(env);
  return wire(env, call(*found->second, args));
}

napi_value Initialize(napi_env env, napi_callback_info info) {
  napi_value args[2];
  bool ok = readArgs(env, info, 2, args) &&
            Session::initialize(readString(env, args[0]), readString(env, args[1]));
  napi_value result;
  napi_get_boolean(env, ok, &result);
  return result;
}

napi_value Open(napi_env env, napi_callback_info info) {
  napi_value args[1];
  if (!readArgs(env, info, 1, args))
    return nullValue(env);
  auto session = std::make_unique<Session>(readString(env, args[0]));
  std::lock_guard<std::mutex> lock(gMutex);
  int64_t handle = gNextHandle++;
  gSessions[handle] = std::move(session);
  napi_value result;
  napi_create_int64(env, handle, &result);
  return result;
}

napi_value Close(napi_env env, napi_callback_info info) {
  napi_value args[1];
  int64_t handle = 0;
  bool closed = readArgs(env, info, 1, args) &&
                napi_get_value_int64(env, args[0], &handle) == napi_ok;
  if (closed) {
    std::lock_guard<std::mutex> lock(gMutex);
    closed = gSessions.erase(handle) > 0;
  }
  napi_value result;
  napi_get_boolean(env, closed, &result);
  return result;
}

napi_value SnapshotOf(napi_env env, napi_callback_info info) {
  return withSession(env, info, 1, [](Session &s, napi_value *) { return s.snapshot(); });
}

napi_value Type(napi_env env, napi_callback_info info) {
  return withSession(env, info, 2, [env](Session &s, napi_value *args) {
    const std::string letter = readString(env, args[1]);
    // Same contract as Android: only one ASCII letter reaches the core; anything else is ignored there.
    const char key = letter.size() == 1 && static_cast<unsigned char>(letter[0]) < 0x80 ? letter[0] : '\0';
    return s.type(key);
  });
}

napi_value Backspace(napi_env env, napi_callback_info info) {
  return withSession(env, info, 1, [](Session &s, napi_value *) { return s.backspace(); });
}

napi_value Confirm(napi_env env, napi_callback_info info) {
  return withSession(env, info, 1, [](Session &s, napi_value *) { return s.confirm(); });
}

napi_value Select(napi_env env, napi_callback_info info) {
  return withSession(env, info, 2, [env](Session &s, napi_value *args) {
    int32_t index = 0;
    napi_get_value_int32(env, args[1], &index);
    return s.select(index);
  });
}

napi_value CommitRaw(napi_env env, napi_callback_info info) {
  return withSession(env, info, 1, [](Session &s, napi_value *) { return s.commitRaw(); });
}

napi_value ChangePage(napi_env env, napi_callback_info info) {
  return withSession(env, info, 2, [env](Session &s, napi_value *args) {
    bool backward = false;
    napi_get_value_bool(env, args[1], &backward);
    return s.changePage(backward);
  });
}

napi_value Clear(napi_env env, napi_callback_info info) {
  return withSession(env, info, 1, [](Session &s, napi_value *) { return s.clear(); });
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor desc[] = {
      {"initialize", nullptr, Initialize, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"open", nullptr, Open, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"close", nullptr, Close, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"snapshot", nullptr, SnapshotOf, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"type", nullptr, Type, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"backspace", nullptr, Backspace, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"confirm", nullptr, Confirm, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"select", nullptr, Select, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"commitRaw", nullptr, CommitRaw, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"changePage", nullptr, ChangePage, nullptr, nullptr, nullptr, napi_default, nullptr},
      {"clear", nullptr, Clear, nullptr, nullptr, nullptr, napi_default, nullptr},
  };
  napi_define_properties(env, exports, sizeof(desc) / sizeof(desc[0]), desc);
  return exports;
}

napi_module gModule = {
    .nm_version = 1,
    .nm_flags = 0,
    .nm_filename = nullptr,
    .nm_register_func = Init,
    .nm_modname = "pressay_ime",
    .nm_priv = nullptr,
    .reserved = {0},
};

} // namespace

extern "C" __attribute__((constructor)) void RegisterPressayImeModule() { napi_module_register(&gModule); }
