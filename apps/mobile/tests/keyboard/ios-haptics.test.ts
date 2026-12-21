import { describe, expect, it } from 'vitest';
import { code, expectAppearsBefore, keyboardSources, read } from '../support/mobile-source';

describe('iOS 打字触觉', () => {
  const keyboard = code(keyboardSources());
  const bridge = code(read('ios/PressayKeyboard/PressayKeyboardModules.mm'));

  it('键盘可见、有完全访问且未关闭触觉时，一次打字请求只触发一次轻震', () => {
    const action = keyboard.split('func surfaceHaptic() {')[1]!.split('\n  }')[0]!;
    expectAppearsBefore(
      action,
      'guard KeyboardHaptics.canPlay(visible: keyboardVisible, fullAccess: hasFullAccess, device: device()) else { return }',
      'UIImpactFeedbackGenerator(style: .light).impactOccurred(intensity: 0.45)',
    );
    expect(action.match(/\.impactOccurred\(/gu)).toHaveLength(1);
    expect(bridge).toMatch(
      /RCT_EXPORT_METHOD\(haptic\)\s*\{\s*\[PressayDelegate surfaceHaptic\];\s*\}/u,
    );
  });

  it('口述、翻译与指令在按下、确认、取消和自动写回时都不能从原生侧触发打字震动', () => {
    // Only the RN action may request an impact. Voice callbacks must not replay it.
    expect(bridge.match(/\bsurfaceHaptic\b/gu)).toHaveLength(1);
    expect(keyboard.match(/\bsurfaceHaptic\b/gu)).toHaveLength(1);
    expect(keyboard.match(/\.impactOccurred\(/gu)).toHaveLength(1);
    expect(keyboard).not.toMatch(/\bhaptic\(|kSystemSoundID_Vibrate/u);
  });
});
