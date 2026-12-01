#import <Foundation/Foundation.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * Librime – the iOS interface for the core session management functions
 *.
 *
 * Only type conversion: Each method is forwarded to `ime/cpp/PressayRime.cpp`, returning its JSON
 * snapshot. Buffering, word selection, and upper screen judgment are all handled within the C++
 * core, and no additional judgment should be added here.
 */
@interface PressayRimeEngine : NSObject

/// Process-level initialization; `sharedDirectory` is included with the package scheme directory
/// (under build/); `userDirectory` is writable.
+ (BOOL)initializeWithSharedDirectory:(NSString *)sharedDirectory
                        userDirectory:(NSString *)userDirectory;

- (instancetype)initWithSchemaID:(NSString *)schemaID NS_DESIGNATED_INITIALIZER;
- (instancetype)init NS_UNAVAILABLE;

- (NSString *)snapshot;
- (NSString *)type:(unichar)letter;
- (NSString *)backspace;
- (NSString *)confirm;
- (NSString *)selectAtIndex:(NSInteger)index;
- (NSString *)commitRaw;
- (NSString *)changePage:(BOOL)backward;
- (NSString *)clear;

@end

NS_ASSUME_NONNULL_END
