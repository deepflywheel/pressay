#import <Foundation/Foundation.h>

/**
 * RN runtime preparation in extension.
 *
 * The host app runs via `RCTAppDelegate`, which calls `RCTAppSetupPrepareApp` at startup; this is
 * the case under Release mode. The function does only one thing—`RCTEnableTurboModule(YES)`. The
 * keyboard extension does not have an AppDelegate. No one does it, so the new architecture doesn't
 * get off the ground (the manifestation is that the RN seems to be created successfully, but
 * nothing is rendered, and no errors are reported). Here it is added; `RCTEnableTurboModule` is a C
 * function, which cannot be directly called by Swift, hence this layer of protection is added.
 */
NS_ASSUME_NONNULL_BEGIN

@interface KeyboardReactSetup : NSObject
+ (void)prepare;
@end

NS_ASSUME_NONNULL_END
