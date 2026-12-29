#import <UIKit/UIKit.h>

NS_ASSUME_NONNULL_BEGIN

/**
 * The RN keyboard surface enables all the actions that can be done natively (src/keyboard/bridge.ts
 * `KeyboardHost`, surface runtime): Do only things related to system interaction—writing hosts,
 * switching keyboards, recording gestures, persistence and touch; no interface decisions should go
 * back to the native system. Implemented by keyboard controller, the module is forwarded on the
 * main thread.
 */
@protocol PressayKeyboardHostDelegate <NSObject>
- (void)surfaceReady;
- (void)surfaceInsertText:(NSString *)text;
- (void)surfaceSetComposition:(NSString *)text;
- (void)surfaceDeleteBackward;
- (void)surfacePerformReturn;
- (void)surfaceSelectKeyboard:(NSString *)identifier;
- (void)surfaceAdvanceInputMode;
- (void)surfaceOpenKeyboardSettings;
- (void)surfaceOpenTranslationSettings;
/// The timestamp associated with touch events (power-on monotonic clock, in milliseconds), i.e.,
/// `T_press` / `T_stop` clock.
- (void)surfaceVoicePressIn:(double)timestampMs NS_SWIFT_NAME(surfaceVoicePressIn(_:));
- (void)surfaceVoicePressOut:(double)timestampMs
                   cancelled:(BOOL)cancelled NS_SWIFT_NAME(surfaceVoicePressOut(_:cancelled:));
/// In the selection of translation targets, it is necessary to choose a language in which the
/// translation can be performed. The candidate is then confirmed as the appropriate translation
/// method. The timestamp `T_confirm` is used for this purpose.
- (void)surfaceVoiceTranslate:(double)timestampMs
                     language:(NSString *)language
    NS_SWIFT_NAME(surfaceVoiceTranslate(_:language:));
/// Press and release the "Help Write" key, with the same timestamp rules as the capsule.
- (void)surfaceCommandPressIn:(double)timestampMs NS_SWIFT_NAME(surfaceCommandPressIn(_:));
- (void)surfaceCommandPressOut:(double)timestampMs
                     cancelled:(BOOL)cancelled NS_SWIFT_NAME(surfaceCommandPressOut(_:cancelled:));
/// The rewrite range picker is released on a range (`all` / `paragraph`): the range becomes the
/// command material and the candidate is confirmed; the timestamp is `T_confirm`.
- (void)surfaceCommandRange:(double)timestampMs
                      scope:(NSString *)scope NS_SWIFT_NAME(surfaceCommandRange(_:scope:));
- (void)surfaceAbortRun;
/// Undo / redo key on the voice face: the latest dictation's text only (PressayDictationUndo).
- (void)surfaceUndoDictation;
- (void)surfaceRedoDictation;
- (void)surfaceNoticeVisibility:(NSInteger)identifier visible:(BOOL)visible NS_SWIFT_NAME(surfaceNoticeVisibility(_:visible:));
- (void)surfaceNoticeAction:(NSInteger)identifier;
- (void)surfaceHaptic;
- (void)surfaceSetGlobeFrame:(CGRect)frame;
- (void)surfaceMarkSwitchTutorialSeen;
- (void)surfaceLog:(NSString *)message;
@end

/**
 * The only interface from the native side to the RN surface (Swift only touches this one class):
 * two RN modules `PressayKeyboardHost` `PressayIme` Is defined in .mm, and the React header file is
 * not included in the Swift bridge.
 */
@interface PressayKeyboardBridge : NSObject

@property(class, nonatomic, weak, nullable) id<PressayKeyboardHostDelegate> delegate;

/// Publish an interface model (JSON); only keep the latest version when the surface is not
/// subscribed, and send a new version after subscription.
+ (void)publishModel:(NSString *)json;
/// Volume during listening (0–1), transferred to the host app via Darwin notification
///; not included in the model.
+ (void)publishLevel:(float)level;
/// The native control of the Earth Key has been pressed: RN first submits the group character
/// buffer.
+ (void)emitGlobePressed;

@end

NS_ASSUME_NONNULL_END
