#import "KeyboardSurfaceHost.h"

#import "KeyboardReactSetup.h"
#import <React/CoreModulesPlugins.h>
#import <React/RCTBundleAssetImageLoader.h>
#import <React/RCTDataRequestHandler.h>
#import <React/RCTHermesInstanceFactory.h>
#import <React/RCTFileRequestHandler.h>
#import <React/RCTGIFImageDecoder.h>
#import <React/RCTImageLoader.h>
#import <React/RCTLocalAssetImageLoader.h>
#import <React/RCTNetworking.h>
#import <RCTRootViewFactory.h>
#import <ReactCommon/RCTTurboModuleManager.h>
#import <react/featureflags/ReactNativeFeatureFlags.h>
#import <react/featureflags/ReactNativeFeatureFlagsOverridesOSSStable.h>
#import <react/nativemodule/defaults/DefaultTurboModules.h>
#import <os/log.h>
#import <objc/runtime.h>

/**
 * Disable all scroll views in the keyboard's system edge effect.
 *
 * Starting from iOS 26, when the scroll view is positioned near the window edge, the system
 * automatically adds a gradient blur layer to the content, making it fade out below the navigation
 * bar and toolbar. The candidate column and toggle bar of the keyboard is a horizontal scroll view
 * right above the keyboard window. The entire area is obscured by this blur. Candidate words are
 * scattered together (proven on actual iPhone devices). RN does not expose this set of attributes,
 * and the scroll view inside is dynamically created as the words change. So, turn them off
 * uniformly when they enter the window; only effective within the keyboard extension process, using
 * only the public interface.
 */
static void PressayDisableScrollEdgeEffects(void) {
  if (@available(iOS 26.0, *)) {
    Method method = class_getInstanceMethod(UIScrollView.class, @selector(didMoveToWindow));
    if (method == NULL) {
      return;
    }
    void (*original)(id, SEL) = (void (*)(id, SEL))method_getImplementation(method);
    IMP replacement = imp_implementationWithBlock(^(UIScrollView *scrollView) {
      original(scrollView, @selector(didMoveToWindow));
      if (scrollView.window == nil) {
        return;
      }
      scrollView.topEdgeEffect.hidden = YES;
      scrollView.leftEdgeEffect.hidden = YES;
      scrollView.bottomEdgeEffect.hidden = YES;
      scrollView.rightEdgeEffect.hidden = YES;
    });
    // When UIScrollView does not implement certain methods itself, these methods are inherited from
    // the parent class. They should be added to this class without modifying the implementation of
    // UIView.
    if (!class_addMethod(UIScrollView.class, @selector(didMoveToWindow), replacement,
                         method_getTypeEncoding(method))) {
      method_setImplementation(method, replacement);
    }
  }
}

/**
 * Extended module assembly: The host app manually loads images and provides dependencies for the
 * two core modules of networking, `RCTAppDelegate`. The extension does not have an AppDelegate; you
 * need to create one yourself. This version only includes components useful for keyboard use. It
 * comes with package images and local resources, but does not include HTTP support. The two native
 * modules of the keyboard are directly named, without relying on scanning the global registry.
 *
 * Starting from RN 0.82, the JS runtime is also provided by the factory proxy: The default factory
 * proxy of the host app will be Hermes. If the extension is not configured, it will be built. An
 * exception occurred during the execution of RCTHost, causing the keyboard to crash on the spot and
 * the system to switch to another keyboard. This issue also only affects Hermes. The C++ core
 * modules (microtasks, etc.) that come with RN are also provided by the default factory proxy; the
 * extension returns null, and JS cannot be found upon startup. `NativeMicrotasksCxx` Surface
 * rendering failed, the keyboard is blank, so it is sent to DefaultTurboModules according to the
 * default proxy.
 */
@interface KeyboardModuleProvider
    : NSObject <RCTTurboModuleManagerDelegate, RCTJSRuntimeConfiguratorProtocol>
@end

@implementation KeyboardModuleProvider

- (Class)getModuleClassFromName:(const char *)name {
  if (strcmp(name, "PressayKeyboardHost") == 0)
    return NSClassFromString(@"PressayKeyboardHostModule");
  if (strcmp(name, "PressayIme") == 0)
    return NSClassFromString(@"PressayImeModule");
  return RCTCoreModulesClassProvider(name);
}

- (id<RCTTurboModule>)getModuleInstanceFromClass:(Class)moduleClass {
  if (moduleClass == RCTImageLoader.class) {
    return [[moduleClass alloc] initWithRedirectDelegate:nil
        loadersProvider:^NSArray<id<RCTImageURLLoader>> *(RCTModuleRegistry *registry) {
          return @[ [RCTBundleAssetImageLoader new], [RCTLocalAssetImageLoader new] ];
        }
        decodersProvider:^NSArray<id<RCTImageDataDecoder>> *(RCTModuleRegistry *registry) {
          return @[ [RCTGIFImageDecoder new] ];
        }];
  }
  if (moduleClass == RCTNetworking.class) {
    // All network requests for the keyboard use native URLSession, without going through RN: Only
    // `data:` and `file:` within the package are recognized here.
    return [[moduleClass alloc]
        initWithHandlersProvider:^NSArray<id<RCTURLRequestHandler>> *(RCTModuleRegistry *registry) {
          return @[ [RCTDataRequestHandler new], [RCTFileRequestHandler new] ];
        }];
  }
  return [moduleClass new];
}

- (JSRuntimeFactoryRef)createJSRuntimeFactory {
  return jsrt_create_hermes_factory();
}

- (std::shared_ptr<facebook::react::TurboModule>)
    getTurboModule:(const std::string &)name
         jsInvoker:(std::shared_ptr<facebook::react::CallInvoker>)jsInvoker {
  return facebook::react::DefaultTurboModules::getTurboModule(name, jsInvoker);
}

@end

@implementation KeyboardSurfaceHost

+ (UIView *)makeSurfaceWithInitialModel:(NSString *)initialModel {
  NSURL *bundleURL = [NSBundle.mainBundle URLForResource:@"keyboard" withExtension:@"jsbundle"];
  if (bundleURL == nil) {
    os_log_error(OS_LOG_DEFAULT, "PressayRN keyboard bundle missing");
    return nil;
  }
  [KeyboardReactSetup prepare];

  // The factory only weakly references the delegate; it must be strongly held. The factory itself
  // remains resident throughout the extension process. Each time the keyboard appears, a new
  // surface is created.
  static KeyboardModuleProvider *provider;
  static RCTRootViewFactory *factory;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    PressayDisableScrollEdgeEffects();
    // The RCTReactNativeFactory of the host app initializes with the OSS stable version's feature
    // switch (such as the microtask queue, etc., which are enabled by this switch); The extension
    // does not run through that factory; it stops in the default mode. As soon as JS runs, it
    // reports "microtasks are disabled during runtime" and the interface appears blank.
    facebook::react::ReactNativeFeatureFlags::override(
        std::make_unique<facebook::react::ReactNativeFeatureFlagsOverridesOSSStable>());
    provider = [KeyboardModuleProvider new];
    RCTRootViewFactoryConfiguration *configuration =
        [[RCTRootViewFactoryConfiguration alloc] initWithBundleURL:bundleURL newArchEnabled:YES];
    configuration.jsRuntimeConfiguratorDelegate = provider;
    factory = [[RCTRootViewFactory alloc] initWithConfiguration:configuration
                                  andTurboModuleManagerDelegate:provider];
  });

  UIView *view = [factory viewWithModuleName:@"PressayKeyboard"
                           initialProperties:@{@"initialModel" : initialModel}];
  view.backgroundColor = UIColor.clearColor;
  return view;
}

@end
