#import <Foundation/Foundation.h>
#import <UIKit/UIKit.h>
#import <objc/runtime.h>
#import <objc/message.h>
#import <os/log.h>
#import <unistd.h>

/**
 * Host identity capture.
 *
 * UIKit sends the host ID to the keyboard extension process: called when the client switches.
 * `_didHandleKeyboardClientChange:shouldConsiderSnapshottingKeyboard:isLocalEvent:`，
 * Parameter `_UIKeyboardChangedInformation` is marked with `sourceBundleIdentifier`. Classes,
 * selectors, and Signatures (`B32@0:8@16B24B28`: returns BOOL, parameter id/BOOL/BOOL) are
 * confirmed during actual machine runtime.
 *
 * Key: These callbacks are only sent to processes that have connected to the keyboard arbitration
 * service. `+automaticSharedArbiterClient` Return nil in the extension (shared instances only exist
 * for processes deemed necessary by the system), so it must be done manually.
 * `-initWithShouldConnect:` Construct one and `startConnection` – zero trigger without connection;
 * how much to hang Hook doesn't work (Actual device test: Even after 0 attempts, it immediately
 * received source=com.apple.mobilenotes after attempting).
 *
 * It must be Objective-C: The callback occurs early in the extension startup, before any view
 * controller. Only `+load` can be installed before it; Swift cannot express `+load`.
 *
 * The capture results are only written to the App Group. The Swift side reads from the normal
 * UserDefaults. There is zero interface coupling between the two sides. Therefore, no bridge file
 * is required. If a class or method is missing, the entire process is skipped, and the return
 * segment automatically slides back to the boot point.
 */

static NSString *const PressayHostBundleIdKey = @"keyboard_host_bundle_id";

/**
 * App Group identifier comes from the build phase: `Config/Pressay.xcconfig` defined as
 * `DF_APP_GROUP`. The Info.plist for this target is provided in `DFAppGroup`, and the entitlements
 * are allocated using the same variable. Write as functions instead of `static NSString *const`:
 * File scope constants cannot be initialized with runtime expressions.
 */
static NSString *PressayAppGroup(void) {
  return [[NSBundle mainBundle] objectForInfoDictionaryKey:@"DFAppGroup"];
}

/** The arbitration client must be strongly referenced to prevent disconnection upon release. */
static id PressayRetainedArbiterClient;

/**
 * Whether it has reused UIKit's own shared instances. Shared instances must never be stopped or
 * replaced—that would affect the system. The arbitration chain of the keyboard, with the cost being
 * problems with typing itself; only our custom clients rebuild sessions.
 */
static BOOL PressayArbiterClientIsShared;

/**
 * Diagnostics shows os_log: NSLog and App Group fail silently in the very early window of `+load`
 * (Real device verification) The os_log can always be accessed if it uses the system's unified
 * logging.
 *
 * Only in DEBUG build output (Development channel not connected to runtime):
 * Release The build preprocessor directly removes the call, the function body is empty, and the
 * compiler eliminates the entire chain.
 */
static void PressayTrace(NSString *line) {
#if DEBUG
  os_log(OS_LOG_DEFAULT, "PressayHostIdentity %{public}@", line);
#else
  (void)line;
#endif
}

static id PressayReadString(id object, NSString *name) {
  SEL getter = NSSelectorFromString(name);
  if (![object respondsToSelector:getter])
    return nil;
  id value = ((id (*)(id, SEL))objc_msgSend)(object, getter);
  return [value isKindOfClass:[NSString class]] && [value length] > 0 ? value : nil;
}

static void PressayAbsorbHostIdentity(id information) {
  if (information == nil) {
    PressayTrace(@"fired: info=nil");
    return;
  }
  id source = PressayReadString(information, @"sourceBundleIdentifier");
  id host = PressayReadString(information, @"hostBundleIdentifier");
  PressayTrace([NSString stringWithFormat:@"fired: source=%@ host=%@ desc=%@", source ?: @"(nil)",
                                          host ?: @"(nil)", information]);
  // Which field represents "current host" is not determined: The real device observed a lag in the
  // return target, indicating that at least In the partial switch, the source describes the host
  // from which it leaves. Both are recorded, determined by the reading side.
  id value = host ?: source;
  if (value == nil)
    return;
  // The system shell is not the host: When the multi-task interface is covered,
  // the source of the arbitration report is it. When returning to the original app, no report is
  // generated again. Accepting everything as it is will turn the real host into an outer shell—no
  // return path to jump to, and the identity initiating the command doesn't match either (verified
  // on real device).
  if ([value isEqualToString:@"com.apple.springboard"])
    return;

  NSUserDefaults *defaults = [[NSUserDefaults alloc] initWithSuiteName:PressayAppGroup()];
  if (defaults == nil)
    return;
  // Write along with the process number and timestamp. The scope must be a **process**, not the
  // order of the clock: this callback... XPC arrives asynchronously, while the connection was
  // established as early as `+load`, so it may occur earlier or later than this time.
  // viewDidLoad——Determine whether the capture time is later than the session start time, and
  // randomly discard the newly obtained true identity. The old values across processes must belong
  // to the previous host, and the latest values within the same process are the current host.
  [defaults setObject:value forKey:PressayHostBundleIdKey];
  [defaults setInteger:(NSInteger)getpid() forKey:@"keyboard_host_bundle_id_pid"];
  [defaults setDouble:[[NSDate date] timeIntervalSince1970] forKey:@"keyboard_host_bundle_id_at"];
  [defaults synchronize];
}

/**
 * The timing of the connection is the key to success or failure of this matter, and **it cannot be
 * done at `+load`**.
 *
 * Actual testing on the real device: The connection establishment in `+load` was "successful"—the
 * object was obtained, and no errors occurred during the startConnection process—but The client
 * change callback never comes (zero `fired:` in the entire log). The reason is that the runloop was
 * not activated at that moment. The keyboard session does not exist yet, so
 * `automaticSharedArbiterClient` must be nil. What we have created is... The orphan client does not
 * receive real input sessions; once it is held, the subsequent time when a real connection should
 * be established is missed. Reentrant protection is disabled, so the host identity will never be
 * received.
 *
 * Therefore, connection is only established during the `UIInputViewController` lifecycle: that is,
 * when the keyboard is actually in use, and shared instances are utilized. It usually already
 * exists; reuse it if possible (UIKit itself uses it). If it cannot be obtained, then revert to
 * custom implementation.
 */
void PressayEnsureArbiterConnection(void) {
  if (PressayRetainedArbiterClient != nil) {
    SEL check = NSSelectorFromString(@"checkConnection");
    if ([PressayRetainedArbiterClient respondsToSelector:check]) {
      ((void (*)(id, SEL))objc_msgSend)(PressayRetainedArbiterClient, check);
    }
    return;
  }
  Class arbiter = NSClassFromString(@"_UIKeyboardArbiterClient");
  if (arbiter == Nil) {
    PressayTrace(@"arbiter: class missing");
    return;
  }

  id client = nil;
  SEL shared = NSSelectorFromString(@"automaticSharedArbiterClient");
  if ([arbiter respondsToSelector:shared]) {
    client = ((id (*)(id, SEL))objc_msgSend)(arbiter, shared);
  }
  BOOL reusedShared = client != nil;
  if (client == nil) {
    SEL initSel = NSSelectorFromString(@"initWithShouldConnect:");
    id fresh = ((id (*)(id, SEL))objc_msgSend)(arbiter, NSSelectorFromString(@"alloc"));
    if (fresh != nil && [fresh respondsToSelector:initSel]) {
      client = ((id (*)(id, SEL, BOOL))objc_msgSend)(fresh, initSel, YES);
    }
  }
  if (client == nil) {
    PressayTrace(@"arbiter: construct failed");
    return;
  }
  // Must strongly reference the holder: Disconnection upon release.
  PressayRetainedArbiterClient = client;
  PressayArbiterClientIsShared = reusedShared;

  SEL start = NSSelectorFromString(@"startConnection");
  if ([client respondsToSelector:start]) {
    ((void (*)(id, SEL))objc_msgSend)(client, start);
  }
  PressayTrace([NSString stringWithFormat:@"arbiter connected (shared=%@) = %@",
                                          reusedShared ? @"YES" : @"NO", client]);
}

static void PressayForgetHostIdentity(void) {
  NSUserDefaults *defaults = [[NSUserDefaults alloc] initWithSuiteName:PressayAppGroup()];
  if (defaults == nil)
    return;
  [defaults removeObjectForKey:PressayHostBundleIdKey];
  [defaults removeObjectForKey:@"keyboard_host_bundle_id_pid"];
  [defaults removeObjectForKey:@"keyboard_host_bundle_id_at"];
  [defaults synchronize];
}

/**
 * When switching hosts, the system creates a new input view controller**within the same extension
 * process**, while the old connection remains bound to On the previous host session, no further
 * client change callbacks were received (Verified on real device: Process 7921 served successively)
 * Memo and WeChat, WeChat segment zero callback, old values sent the host app back to the memo.
 *
 * Therefore, the connection must be re-established for each session, and **the previous host must
 * be forgotten**: it is better to downgrade until the new callback arrives. Even when sliding back
 * to the guide, one cannot use the old identity to jump into the wrong app—jumping into the wrong
 * app is worse than not being able to jump at all.
 */
void PressayRenewArbiterConnection(void) {
  PressayForgetHostIdentity();
  if (!PressayArbiterClientIsShared && PressayRetainedArbiterClient != nil) {
    SEL stop = NSSelectorFromString(@"stopConnection");
    if ([PressayRetainedArbiterClient respondsToSelector:stop]) {
      ((void (*)(id, SEL))objc_msgSend)(PressayRetainedArbiterClient, stop);
    }
    PressayRetainedArbiterClient = nil;
  }
  PressayEnsureArbiterConnection();
}

@interface PressayHostIdentity : NSObject
@end

@implementation PressayHostIdentity

+ (void)load {
  NSArray<NSString *> *names =
      @[ @"_UIKeyboardArbiterClient", @"_UIKeyboardArbiterClientInputDestination" ];

  SEL selector = NSSelectorFromString(
      @"_didHandleKeyboardClientChange:shouldConsiderSnapshottingKeyboard:isLocalEvent:");
  for (NSString *name in names) {
    Class target = NSClassFromString(name);
    if (target == Nil) {
      PressayTrace([NSString stringWithFormat:@"load: %@ ABSENT", name]);
      continue;
    }
    Method method = class_getInstanceMethod(target, selector);
    if (method == NULL) {
      PressayTrace([NSString stringWithFormat:@"load: %@ no method", name]);
      continue;
    }
    PressayTrace([NSString stringWithFormat:@"load: %@ hooked", name]);
    typedef BOOL (*PressayChangeIMP)(id, SEL, id, BOOL, BOOL);
    PressayChangeIMP original = (PressayChangeIMP)method_getImplementation(method);
    IMP replacement =
        imp_implementationWithBlock(^BOOL(id receiver, id information, BOOL snapshot, BOOL local) {
          PressayAbsorbHostIdentity(information);
          return original(receiver, selector, information, snapshot, local);
        });
    method_setImplementation(method, replacement);
  }

  // Upstream XPC entry: It is executed upon initial establishment, not only during "changes".
  SEL upstream = NSSelectorFromString(@"queue_keyboardChanged:onComplete:");
  for (NSString *name in names) {
    Class target = NSClassFromString(name);
    if (target == Nil)
      continue;
    Method method = class_getInstanceMethod(target, upstream);
    if (method == NULL) {
      PressayTrace([NSString stringWithFormat:@"up: %@ no method", name]);
      continue;
    }
    PressayTrace([NSString stringWithFormat:@"up: %@ hooked", name]);
    typedef void (*PressayChangedIMP)(id, SEL, id, id);
    PressayChangedIMP original = (PressayChangedIMP)method_getImplementation(method);
    IMP replacement = imp_implementationWithBlock(^(id receiver, id information, id completion) {
      PressayTrace(
          [NSString stringWithFormat:@"up fired: %@", NSStringFromClass([information class])]);
      PressayAbsorbHostIdentity(information);
      original(receiver, upstream, information, completion);
    });
    method_setImplementation(method, replacement);
  }

  // Connect is attached to the keyboard lifecycle, not created directly here: see
  // PressayEnsureArbiterConnection Description——The `+load` moment is created as an orphan client
  // that receives no events. Hanging Use UIInputViewController instead of having the Swift side
  // call it, to maintain zero coupling between the two sides. viewDidLoad marks a new session once
  // (a new controller will be created when the host is changed), so it is done here Full
  // reconstruction; viewWillAppear: Runs every time the keyboard appears, only performing
  // reconstruction to overwrite the "first attempt shared" The instance is not ready yet. Both
  // should be logged: whether the session boundary has actually occurred can only be determined
  // through actual testing.
  for (NSString *name in @[ @"viewDidLoad", @"viewWillAppear:" ]) {
    SEL hook = NSSelectorFromString(name);
    Method method = class_getInstanceMethod([UIInputViewController class], hook);
    if (method == NULL) {
      PressayTrace([NSString stringWithFormat:@"life: %@ no method", name]);
      continue;
    }
    BOOL takesArgument = [name hasSuffix:@":"];
    typedef void (*PressayLifecycleIMP)(id, SEL);
    typedef void (*PressayLifecycleArgIMP)(id, SEL, BOOL);
    IMP originalIMP = method_getImplementation(method);
    IMP replacement;
    if (takesArgument) {
      PressayLifecycleArgIMP original = (PressayLifecycleArgIMP)originalIMP;
      replacement = imp_implementationWithBlock(^(id receiver, BOOL animated) {
        PressayTrace(@"life: viewWillAppear");
        PressayEnsureArbiterConnection();
        original(receiver, hook, animated);
      });
    } else {
      PressayLifecycleIMP original = (PressayLifecycleIMP)originalIMP;
      replacement = imp_implementationWithBlock(^(id receiver) {
        PressayTrace(@"life: viewDidLoad -> renew");
        PressayRenewArbiterConnection();
        original(receiver, hook);
      });
    }
    method_setImplementation(method, replacement);
    PressayTrace([NSString stringWithFormat:@"life: %@ hooked", name]);
  }
}

@end
