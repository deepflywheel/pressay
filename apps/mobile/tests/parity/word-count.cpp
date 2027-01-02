// Exercise the production HarmonyOS callback against Node's N-API host.
#include <node_api.h>
#include "WordCountNapi.h"

NAPI_MODULE_INIT() {
  napi_value fn;
  napi_create_function(env, "countWords", NAPI_AUTO_LENGTH, CountWords, nullptr, &fn);
  return fn;
}
