// "Prevent activation" marker for capsule window
//.
//
// The `type: 'panel'` window class in Electron (ElectronNSPanel) inherits from NSWindow instead of
// NSPanel: It only sets NSWindowStyleMaskNonactivatingPanel on the getter of `styleMask`. AppKit
// only synchronizes this "preventive activation" flag with the WindowServer side during the
// initialization of NSPanel. The result is that the mask appears to be set, but the marker is never
// activated. Clicking on the overlay still activates the application and brings the main window to
// the foreground. The only way to add this marker to an already created window is through the
// private methods of NSWindow.
// `_setPreventsActivation:`; This module is only responsible for this task, nothing else.
//
// Use N-API instead of V8 API: The ABI is stable. Compiling once using the native Node header files
// will allow loading on any Electron version. Do not need electron-rebuild (npmRebuild in
// electron-builder.yml is still false).
#import <AppKit/AppKit.h>
#import <objc/message.h>

#include <node_api.h>

namespace {

NSWindow *WindowFromHandle(napi_env env, napi_value handle) {
  void *data = nullptr;
  size_t length = 0;
  if (napi_get_buffer_info(env, handle, &data, &length) != napi_ok || data == nullptr ||
      length < sizeof(NSView *)) {
    napi_throw_type_error(env, nullptr, "expected BrowserWindow.getNativeWindowHandle() buffer");
    return nil;
  }
  NSView *view = *reinterpret_cast<NSView **>(data);
  NSWindow *window = view ? [view window] : nil;
  if (!window) {
    napi_throw_error(env, nullptr, "native window handle does not resolve to an NSWindow");
    return nil;
  }
  return window;
}

napi_value Boolean(napi_env env, bool value) {
  napi_value result;
  napi_get_boolean(env, value, &result);
  return result;
}

// Returning true indicates that the marker has been written; false indicates that this private
// method is not available on the current macOS (the caller should handle this case appropriately).
napi_value SetPreventsActivation(napi_env env, napi_callback_info info) {
  size_t argc = 2;
  napi_value argv[2];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 2) {
    napi_throw_type_error(env, nullptr, "setPreventsActivation(handle, prevents)");
    return nullptr;
  }
  NSWindow *window = WindowFromHandle(env, argv[0]);
  if (!window)
    return nullptr;
  bool prevents = false;
  napi_get_value_bool(env, argv[1], &prevents);

  SEL selector = NSSelectorFromString(@"_setPreventsActivation:");
  if (![window respondsToSelector:selector])
    return Boolean(env, false);
  reinterpret_cast<void (*)(id, SEL, BOOL)>(objc_msgSend)(window, selector, prevents ? YES : NO);
  return Boolean(env, true);
}

void SetProperty(napi_env env, napi_value object, const char *name, napi_value value) {
  napi_set_named_property(env, object, name, value);
}

// Read-only echo for host test case assertions: indicates whether it has been set, the class name,
// and whether Titled and Nonactivating are present in the mask.
napi_value Inspect(napi_env env, napi_callback_info info) {
  size_t argc = 1;
  napi_value argv[1];
  napi_get_cb_info(env, info, &argc, argv, nullptr, nullptr);
  if (argc < 1) {
    napi_throw_type_error(env, nullptr, "inspect(handle)");
    return nullptr;
  }
  NSWindow *window = WindowFromHandle(env, argv[0]);
  if (!window)
    return nullptr;

  napi_value result;
  napi_create_object(env, &result);

  SEL getter = NSSelectorFromString(@"_preventsActivation");
  if ([window respondsToSelector:getter]) {
    BOOL prevents = reinterpret_cast<BOOL (*)(id, SEL)>(objc_msgSend)(window, getter);
    SetProperty(env, result, "preventsActivation", Boolean(env, prevents == YES));
  } else {
    napi_value null;
    napi_get_null(env, &null);
    SetProperty(env, result, "preventsActivation", null);
  }

  NSWindowStyleMask mask = [window styleMask];
  SetProperty(env, result, "hasTitledStyle", Boolean(env, (mask & NSWindowStyleMaskTitled) != 0));
  SetProperty(env, result, "hasNonactivatingPanelMask",
              Boolean(env, (mask & NSWindowStyleMaskNonactivatingPanel) != 0));
  SetProperty(env, result, "isNSPanel", Boolean(env, [window isKindOfClass:[NSPanel class]]));

  napi_value className;
  napi_create_string_utf8(env, NSStringFromClass([window class]).UTF8String, NAPI_AUTO_LENGTH,
                          &className);
  SetProperty(env, result, "className", className);
  return result;
}

napi_value Init(napi_env env, napi_value exports) {
  napi_property_descriptor descriptors[] = {
      {"setPreventsActivation", nullptr, SetPreventsActivation, nullptr, nullptr, nullptr,
       napi_enumerable, nullptr},
      {"inspect", nullptr, Inspect, nullptr, nullptr, nullptr, napi_enumerable, nullptr},
  };
  napi_define_properties(env, exports, sizeof(descriptors) / sizeof(descriptors[0]), descriptors);
  return exports;
}

} // namespace

NAPI_MODULE(pressay_panel_activation, Init)
