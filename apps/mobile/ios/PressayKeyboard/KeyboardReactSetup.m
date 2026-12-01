#import "KeyboardReactSetup.h"

#import <React/RCTAssert.h>
#import <React/RCTBridge.h>
#import <React/RCTLog.h>
#import <os/log.h>

/**
 * Diagnostics for RN in keyboard extension: Development builds are in plaintext, while release
 * builds are handled by os_log with default privacy settings (parameter masking). RN logs and JS
 * exceptions may contain text entered by the user. When releasing the build, they should not be
 * left in the system logs as they are.
 */
#if DEBUG
#define PRESSAY_TEXT "%{public}@"
#else
#define PRESSAY_TEXT "%@"
#endif

/**
 * The last record of uncaptured ObjC exceptions: The crash report extension is only provided to
 * `objc_exception_rethrow`.
 * `_objc_terminate` This handler is called before abort, and it is the only place where both the
 * exception name and cause can be obtained.
 */
static void PressayLogUncaught(NSException *exception) {
  os_log_error(OS_LOG_DEFAULT, "PressayCrash %{public}@: " PRESSAY_TEXT, exception.name,
               exception.reason);
  for (NSString *frame in exception.callStackSymbols) {
    os_log_error(OS_LOG_DEFAULT, "PressayCrash   %{public}@", frame);
  }
}

@implementation KeyboardReactSetup

+ (void)prepare {
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSSetUncaughtExceptionHandler(&PressayLogUncaught);

    // The logs of RN are only sent to the stderr by default, and cannot be seen in the extended
    // process. You need to switch to os_log to read them on the real machine.
    RCTSetLogFunction(^(RCTLogLevel level, RCTLogSource source, NSString *fileName,
                        NSNumber *lineNumber, NSString *message) {
      os_log_error(OS_LOG_DEFAULT, "PressayRN [%ld] %{public}@:%{public}@ " PRESSAY_TEXT,
                   (long)level, fileName ?: @"?", lineNumber ?: @0, message);
    });

    /**
     * Prevent RN's assert and fatal from becoming abort: Without `RCTAppDelegate`, no one will
     * implement these three handlers; the default implementation will throw an error. NSException
     * means that in the keyboard extension, the entire keyboard disappears, and the context in
     * which the user is typing is also gone. For the input method, "lacking one function" is always
     * better than "the input method crashing". The three rules should be downgraded to logs.
     */
    RCTSetAssertFunction(^(NSString *condition, NSString *fileName, NSNumber *lineNumber,
                           NSString *function, NSString *message) {
      os_log_error(OS_LOG_DEFAULT,
                   "PressayAssert %{public}@:%{public}@ %{public}@ | %{public}@ | " PRESSAY_TEXT,
                   fileName ?: @"?", lineNumber ?: @0, function ?: @"?", condition ?: @"?",
                   message ?: @"");
    });
    RCTSetFatalHandler(^(NSError *error) {
      os_log_error(OS_LOG_DEFAULT, "PressayFatal " PRESSAY_TEXT, error.localizedDescription);
    });
    RCTSetFatalExceptionHandler(^(NSException *exception) {
      PressayLogUncaught(exception);
    });

    // The host app is called by `RCTAppDelegate` from `RCTAppSetupPrepareApp`. In the Release
    // version, it only does this one thing; no one does anything in the extensions, and the new
    // architecture won’t work.
    RCTEnableTurboModule(YES);
  });
}

@end
