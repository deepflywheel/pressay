// Simulator-only fixture. Never link this into the app or its keyboard extension.
#import <UIKit/UIKit.h>

#if !TARGET_OS_SIMULATOR
#error This fixture may only run on a simulator.
#endif

@interface FixtureSceneDelegate : UIResponder <UIWindowSceneDelegate>
@property(nonatomic, strong) UIWindow *window;
@end

@implementation FixtureSceneDelegate
- (void)scene:(UIScene *)scene
    willConnectToSession:(UISceneSession *)session
                 options:(UISceneConnectionOptions *)options {
  self.window = [[UIWindow alloc] initWithWindowScene:(UIWindowScene *)scene];
  self.window.rootViewController = [UIViewController new];
  [self.window makeKeyAndVisible];
}

- (void)sceneDidBecomeActive:(UIScene *)scene {
  NSString *draft = NSProcessInfo.processInfo.environment[@"PRESSAY_SCREENSHOT_TEXT"];
  if (draft.length == 0)
    return;
  [UIPasteboard.generalPasteboard setItems:@[ @{@"public.utf8-plain-text" : draft} ]
                                   options:@{UIPasteboardOptionLocalOnly : @YES}];
}
@end

@interface FixtureDelegate : UIResponder <UIApplicationDelegate>
@end
@implementation FixtureDelegate
@end

int main(int argc, char **argv) {
  @autoreleasepool {
    return UIApplicationMain(argc, argv, nil, NSStringFromClass([FixtureDelegate class]));
  }
}
