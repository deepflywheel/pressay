#import "PressayKeyboardModules.h"

#import "PressayRimeEngine.h"
#import <React/RCTBridgeModule.h>
#import <React/RCTEventEmitter.h>
#import <os/log.h>

/// Same as the event name in src/keyboard/bridge.ts.
static NSString *const PressayModelEvent = @"PressayKeyboardModel";
static NSString *const PressayLevelEvent = @"PressayKeyboardLevel";
static NSString *const PressayGlobeEvent = @"PressayKeyboardGlobe";

@interface PressayKeyboardHostModule : RCTEventEmitter <RCTBridgeModule>
- (void)emitModel:(NSString *)json;
- (void)emitLevel:(float)level;
- (void)emitGlobe;
@end

static __weak id<PressayKeyboardHostDelegate> PressayDelegate;
static __weak PressayKeyboardHostModule *PressayCurrentHost;
static NSString *PressayLatestModel;

@implementation PressayKeyboardBridge

+ (id<PressayKeyboardHostDelegate>)delegate {
  return PressayDelegate;
}

+ (void)setDelegate:(id<PressayKeyboardHostDelegate>)delegate {
  PressayDelegate = delegate;
}

+ (void)publishModel:(NSString *)json {
  if ([json isEqualToString:PressayLatestModel])
    return;
  PressayLatestModel = [json copy];
  [PressayCurrentHost emitModel:json];
}

+ (void)publishLevel:(float)level {
  [PressayCurrentHost emitLevel:level];
}

+ (void)emitGlobePressed {
  [PressayCurrentHost emitGlobe];
}

@end

@implementation PressayKeyboardHostModule {
  BOOL _observing;
}

RCT_EXPORT_MODULE(PressayKeyboardHost)

+ (BOOL)requiresMainQueueSetup {
  return YES;
}

- (dispatch_queue_t)methodQueue {
  // The host text proxy and view only interact in the main thread; JavaScript calls are queued in
  // the main queue in the order they arrive.
  return dispatch_get_main_queue();
}

- (NSArray<NSString *> *)supportedEvents {
  return @[ PressayModelEvent, PressayLevelEvent, PressayGlobeEvent ];
}

- (void)startObserving {
  _observing = YES;
  PressayCurrentHost = self;
}

- (void)stopObserving {
  _observing = NO;
}

- (void)emitModel:(NSString *)json {
  if (_observing)
    [self sendEventWithName:PressayModelEvent body:@{@"json" : json}];
}

- (void)emitLevel:(float)level {
  if (_observing)
    [self sendEventWithName:PressayLevelEvent body:@{@"level" : @(level)}];
}

- (void)emitGlobe {
  if (_observing)
    [self sendEventWithName:PressayGlobeEvent body:@{}];
}

RCT_EXPORT_METHOD(ready) {
  PressayCurrentHost = self;
  [PressayDelegate surfaceReady];
  if (PressayLatestModel)
    [self emitModel:PressayLatestModel];
}

RCT_EXPORT_METHOD(insertText : (NSString *)text) { [PressayDelegate surfaceInsertText:text]; }

RCT_EXPORT_METHOD(setComposition : (NSString *)text) {
  [PressayDelegate surfaceSetComposition:text];
}

RCT_EXPORT_METHOD(deleteBackward) { [PressayDelegate surfaceDeleteBackward]; }

RCT_EXPORT_METHOD(performReturn) { [PressayDelegate surfacePerformReturn]; }

RCT_EXPORT_METHOD(selectKeyboard : (NSString *)identifier) {
  [PressayDelegate surfaceSelectKeyboard:identifier];
}

RCT_EXPORT_METHOD(advanceInputMode) { [PressayDelegate surfaceAdvanceInputMode]; }

RCT_EXPORT_METHOD(openTranslationSettings) { [PressayDelegate surfaceOpenTranslationSettings]; }
RCT_EXPORT_METHOD(openKeyboardSettings) { [PressayDelegate surfaceOpenKeyboardSettings]; }

RCT_EXPORT_METHOD(voicePressIn : (double)timestampMs) {
  [PressayDelegate surfaceVoicePressIn:timestampMs];
}

RCT_EXPORT_METHOD(voicePressOut : (double)timestampMs cancelled : (BOOL)cancelled) {
  [PressayDelegate surfaceVoicePressOut:timestampMs cancelled:cancelled];
}

RCT_EXPORT_METHOD(voiceTranslate : (double)timestampMs language : (NSString *)language) {
  [PressayDelegate surfaceVoiceTranslate:timestampMs language:language];
}

RCT_EXPORT_METHOD(commandPressIn : (double)timestampMs) {
  [PressayDelegate surfaceCommandPressIn:timestampMs];
}

RCT_EXPORT_METHOD(commandPressOut : (double)timestampMs cancelled : (BOOL)cancelled) {
  [PressayDelegate surfaceCommandPressOut:timestampMs cancelled:cancelled];
}

RCT_EXPORT_METHOD(commandRange : (double)timestampMs scope : (NSString *)scope) {
  [PressayDelegate surfaceCommandRange:timestampMs scope:scope];
}

RCT_EXPORT_METHOD(abortRun) { [PressayDelegate surfaceAbortRun]; }

RCT_EXPORT_METHOD(undoDictation) { [PressayDelegate surfaceUndoDictation]; }

RCT_EXPORT_METHOD(redoDictation) { [PressayDelegate surfaceRedoDictation]; }

RCT_EXPORT_METHOD(noticeVisibility : (double)identifier visible : (BOOL)visible) {
  [PressayDelegate surfaceNoticeVisibility:(NSInteger)identifier visible:visible];
}

RCT_EXPORT_METHOD(noticeAction : (double)identifier) {
  [PressayDelegate surfaceNoticeAction:(NSInteger)identifier];
}

RCT_EXPORT_METHOD(haptic) { [PressayDelegate surfaceHaptic]; }

RCT_EXPORT_METHOD(setGlobeFrame : (double)x y : (double)y width : (double)width height : (double)
                      height) {
  [PressayDelegate surfaceSetGlobeFrame:CGRectMake(x, y, width, height)];
}

RCT_EXPORT_METHOD(markSwitchTutorialSeen) { [PressayDelegate surfaceMarkSwitchTutorialSeen]; }

RCT_EXPORT_METHOD(log : (NSString *)message) { [PressayDelegate surfaceLog:message]; }

@end

/**
 * Input method engine session (the product behavior Method
 * Engine): Both ends send the same C++ core a JSON snapshot. Conversation operations are executed
 * on a serial queue without blocking the JS thread from the main thread.
 */
@interface PressayImeModule : NSObject <RCTBridgeModule>
@end

@implementation PressayImeModule {
  PressayRimeEngine *_session;
  dispatch_queue_t _queue;
}

RCT_EXPORT_MODULE(PressayIme)

static NSString *const PressayImeNotReady = @"{\"ready\":false}";

+ (BOOL)requiresMainQueueSetup {
  return NO;
}

- (instancetype)init {
  if (self = [super init]) {
    _queue = dispatch_queue_create("ai.pressay.keyboard.rime", DISPATCH_QUEUE_SERIAL);
  }
  return self;
}

- (dispatch_queue_t)methodQueue {
  return _queue;
}

/**
 * Process initialization is done only once: implemented with the package scheme in `Rime/`. The
 * writable directory can store custom caches: the current scheme does not include user term
 * frequency. librime only writes a record of the last plan's user.yaml file, without any typed
 * content. It can be cleared by the system without any issues
 *.
 */
+ (BOOL)initializeRime {
  static BOOL ready = NO;
  static dispatch_once_t once;
  dispatch_once(&once, ^{
    NSURL *shared = [NSBundle.mainBundle URLForResource:@"Rime" withExtension:nil];
    if (shared == nil) {
      os_log_error(OS_LOG_DEFAULT, "PressayIME Rime bundle missing");
      return;
    }
    NSURL *caches = [NSFileManager.defaultManager URLsForDirectory:NSCachesDirectory
                                                         inDomains:NSUserDomainMask]
                            .firstObject
                        ?: [NSURL fileURLWithPath:NSTemporaryDirectory()];
    NSURL *user = [caches URLByAppendingPathComponent:@"rime" isDirectory:YES];
    [NSFileManager.defaultManager createDirectoryAtURL:user
                           withIntermediateDirectories:YES
                                            attributes:nil
                                                 error:nil];
    ready = [PressayRimeEngine initializeWithSharedDirectory:shared.path userDirectory:user.path];
  });
  return ready;
}

- (NSString *)current:(NSString * (^)(PressayRimeEngine *session))block {
  return _session ? block(_session) : PressayImeNotReady;
}

RCT_EXPORT_METHOD(open : (NSString *)schema resolve : (RCTPromiseResolveBlock)
                      resolve reject : (RCTPromiseRejectBlock)reject) {
  // If the establishment fails, the status will be downgraded to “not ready”. Please enter the
  // characters directly, without any word segmentation (e.g.,
  // the product behavior# input method engine).
  _session =
      [PressayImeModule initializeRime] ? [[PressayRimeEngine alloc] initWithSchemaID:schema] : nil;
  resolve([self current:^NSString *(PressayRimeEngine *session) {
    return [session snapshot];
  }]);
}

RCT_EXPORT_METHOD(close : (RCTPromiseResolveBlock)resolve reject : (RCTPromiseRejectBlock)reject) {
  _session = nil;
  resolve([NSNull null]);
}

RCT_EXPORT_METHOD(type : (NSString *)letter resolve : (RCTPromiseResolveBlock)
                      resolve reject : (RCTPromiseRejectBlock)reject) {
  if (letter.length == 0) {
    resolve([self current:^NSString *(PressayRimeEngine *session) {
      return [session snapshot];
    }]);
    return;
  }
  unichar key = [letter characterAtIndex:0];
  resolve([self current:^NSString *(PressayRimeEngine *session) {
    return [session type:key];
  }]);
}

RCT_EXPORT_METHOD(backspace : (RCTPromiseResolveBlock)resolve reject : (RCTPromiseRejectBlock)
                      reject) {
  resolve([self current:^NSString *(PressayRimeEngine *session) {
    return [session backspace];
  }]);
}

RCT_EXPORT_METHOD(confirm : (RCTPromiseResolveBlock)resolve reject : (RCTPromiseRejectBlock)
                      reject) {
  resolve([self current:^NSString *(PressayRimeEngine *session) {
    return [session confirm];
  }]);
}

RCT_EXPORT_METHOD(select : (double)index resolve : (RCTPromiseResolveBlock)
                      resolve reject : (RCTPromiseRejectBlock)reject) {
  resolve([self current:^NSString *(PressayRimeEngine *session) {
    return [session selectAtIndex:(NSInteger)index];
  }]);
}

RCT_EXPORT_METHOD(commitRaw : (RCTPromiseResolveBlock)resolve reject : (RCTPromiseRejectBlock)
                      reject) {
  resolve([self current:^NSString *(PressayRimeEngine *session) {
    return [session commitRaw];
  }]);
}

RCT_EXPORT_METHOD(changePage : (BOOL)backward resolve : (RCTPromiseResolveBlock)
                      resolve reject : (RCTPromiseRejectBlock)reject) {
  resolve([self current:^NSString *(PressayRimeEngine *session) {
    return [session changePage:backward];
  }]);
}

RCT_EXPORT_METHOD(clear : (RCTPromiseResolveBlock)resolve reject : (RCTPromiseRejectBlock)reject) {
  resolve([self current:^NSString *(PressayRimeEngine *session) {
    return [session clear];
  }]);
}

@end
