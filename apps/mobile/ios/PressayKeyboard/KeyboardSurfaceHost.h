#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * React Native Host on keyboard surface.
 *
 * The interface that is displayed here represents the entire keyboard. No keys are drawn on the
 * native side; if it fails, the keyboard will appear blank. Therefore, a log is recorded for each
 * failed path—there are no other observable channels in the extended process.
 *
 * Implementation is in Objective-C++: `RCTTurboModuleManagerDelegate` with C++ dependencies, unable
 * to pass through the Swift bridge. This header file exposes only a pure ObjC entry point; all C++
 * code is contained within .mm files.
 */
@interface KeyboardSurfaceHost : NSObject

/// The first model is provided with initial attributes, and the first frame is complete. If the
/// bundle is missing, it returns nil and has been logged in os_log.
+ (nullable UIView *)makeSurfaceWithInitialModel:(NSString *)initialModel;

@end

NS_ASSUME_NONNULL_END
