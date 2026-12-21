#import <Foundation/Foundation.h>
#import <objc/runtime.h>

// The recording animation keeps the app under test from ever going idle, so XCUITest would wait
// 60 seconds before every tap. Replace the wait-for-idle with a no-op in this test bundle.
@interface PressayDriverQuiescence : NSObject
@end

@implementation PressayDriverQuiescence
+ (void)load {
  Class cls = NSClassFromString(@"XCUIApplicationProcess");
  for (NSString *name in @[@"waitForQuiescenceIncludingAnimationsIdle:", @"waitForQuiescenceIncludingAnimationsIdle:isPreEvent:"]) {
    Method method = class_getInstanceMethod(cls, NSSelectorFromString(name));
    if (method == NULL) continue;
    if ([name hasSuffix:@"isPreEvent:"]) {
      method_setImplementation(method, imp_implementationWithBlock(^(id receiver, BOOL animations, BOOL preEvent) {}));
    } else {
      method_setImplementation(method, imp_implementationWithBlock(^(id receiver, BOOL animations) {}));
    }
  }
}
@end
