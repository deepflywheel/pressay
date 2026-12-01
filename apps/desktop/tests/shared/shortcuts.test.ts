import { describe, expect, it } from 'vitest';

import {
  DEFAULT_VOICE_SHORTCUT,
  describeShortcutKey,
  expandShortcutBindingSides,
  orderShortcutKeys,
  SHORTCUT_BINDING_SCHEMA,
  SHORTCUT_KEY_SCHEMA,
  shortcutBindingMatchesPressed,
  shortcutBindingSchemaForPlatform,
  WINDOWS_DEFAULT_VOICE_SHORTCUT,
} from '../../src/shared/shortcuts.js';

describe('shortcutBindingMatchesPressed', () => {
  it('单独按 Fn 触发口述', () => {
    expect(shortcutBindingMatchesPressed(DEFAULT_VOICE_SHORTCUT, ['Fn'])).toBe(true);
  });

  it('按键顺序不影响判定', () => {
    const binding = SHORTCUT_BINDING_SCHEMA.parse(['Fn', 'D']);

    expect(shortcutBindingMatchesPressed(binding, ['D', 'Fn'])).toBe(true);
  });

  it('多按绑定之外的键不命中', () => {
    expect(
      shortcutBindingMatchesPressed(DEFAULT_VOICE_SHORTCUT, ['Fn', 'Space', 'LeftCommand']),
    ).toBe(false);
  });

  it('重复上报同一键不命中', () => {
    expect(shortcutBindingMatchesPressed(DEFAULT_VOICE_SHORTCUT, ['Fn', 'Fn'])).toBe(false);
  });

  it('没有按下任何键时不触发', () => {
    expect(shortcutBindingMatchesPressed(DEFAULT_VOICE_SHORTCUT, [])).toBe(false);
  });

  it('按下无关的键不触发', () => {
    expect(shortcutBindingMatchesPressed(DEFAULT_VOICE_SHORTCUT, ['LeftCommand', 'C'])).toBe(false);
  });

  it('只按下组合键的一部分不触发', () => {
    const binding = SHORTCUT_BINDING_SCHEMA.parse(['Fn', 'D']);

    expect(shortcutBindingMatchesPressed(binding, ['Fn'])).toBe(false);
    expect(shortcutBindingMatchesPressed(binding, ['Fn', 'D'])).toBe(true);
  });
});

describe('orderShortcutKeys', () => {
  it('修饰键在前、主键在后，不随按下先后变化', () => {
    expect(orderShortcutKeys(['A', 'LeftAlt', 'LeftShift'])).toEqual(['LeftAlt', 'LeftShift', 'A']);
    expect(orderShortcutKeys(['K', 'Command', 'Shift', 'Option', 'Control'])).toEqual([
      'Control',
      'Option',
      'Shift',
      'Command',
      'K',
    ]);
    expect(orderShortcutKeys(['S', 'Shift', 'Windows'])).toEqual(['Windows', 'Shift', 'S']);
  });

  it('同类修饰键左侧在前；非修饰键保持原有相对顺序；不改动入参', () => {
    const keys = ['Space', 'RightShift', 'D', 'LeftShift', 'Fn'];

    expect(orderShortcutKeys(keys)).toEqual(['Fn', 'LeftShift', 'RightShift', 'Space', 'D']);
    expect(keys).toEqual(['Space', 'RightShift', 'D', 'LeftShift', 'Fn']);
  });
});

describe('describeShortcutKey', () => {
  it('修饰键给出 macOS 键帽符号，不带任何语言', () => {
    expect(describeShortcutKey('Command')).toEqual({ symbol: '⌘', qualifier: null });
    expect(describeShortcutKey('Shift')).toEqual({ symbol: '⇧', qualifier: null });
    expect(describeShortcutKey('A')).toEqual({ symbol: 'A', qualifier: null });
  });

  it('单侧修饰键只给出物理侧的结构，侧别文字由界面语言决定', () => {
    expect(describeShortcutKey('LeftCommand')).toEqual({ symbol: '⌘', qualifier: 'left' });
    expect(describeShortcutKey('RightAlt')).toEqual({ symbol: 'Alt', qualifier: 'right' });
    expect(describeShortcutKey('LeftControl')).toEqual({ symbol: 'Ctrl', qualifier: 'left' });
  });

  it('数字键盘键同样只给结构', () => {
    expect(describeShortcutKey('Keypad0')).toEqual({ symbol: '0', qualifier: 'keypad' });
    expect(describeShortcutKey('KeypadEnter')).toEqual({ symbol: '↩', qualifier: 'keypad' });
  });

  it('Fn 保持字面量——macOS 没有为它约定符号', () => {
    expect(describeShortcutKey('Fn')).toEqual({ symbol: 'Fn', qualifier: null });
  });

  it('任何键的符号都不含 CJK 文字：自然语言只属于界面文案表', () => {
    for (const key of SHORTCUT_KEY_SCHEMA.options) {
      expect(describeShortcutKey(key).symbol, key).not.toMatch(/\p{Script=Han}/u);
    }
  });
});

describe('Windows 默认绑定', () => {
  it('是空格右侧的右 Alt 单键，与官网帮助、引导推荐句一致', () => {
    expect(WINDOWS_DEFAULT_VOICE_SHORTCUT).toEqual(['RightAlt']);
  });

  it('只接受这一枚物理键：AltGr 合成的左 Ctrl + 右 Alt 与左 Alt 都不算', () => {
    expect(shortcutBindingMatchesPressed(WINDOWS_DEFAULT_VOICE_SHORTCUT, ['RightAlt'])).toBe(true);
    expect(
      shortcutBindingMatchesPressed(WINDOWS_DEFAULT_VOICE_SHORTCUT, ['LeftControl', 'RightAlt']),
    ).toBe(false);
    expect(shortcutBindingMatchesPressed(WINDOWS_DEFAULT_VOICE_SHORTCUT, ['LeftAlt'])).toBe(false);
  });
});

describe('修饰键左右语义', () => {
  it('通用 Command 展开为左右任一侧', () => {
    expect(expandShortcutBindingSides(['Command', 'Space'])).toEqual([
      ['LeftCommand', 'Space'],
      ['RightCommand', 'Space'],
    ]);
    const binding = SHORTCUT_BINDING_SCHEMA.parse(['Command']);

    expect(shortcutBindingMatchesPressed(binding, ['LeftCommand'])).toBe(true);
    expect(shortcutBindingMatchesPressed(binding, ['RightCommand'])).toBe(true);
  });

  it('单侧绑定不接受另一侧', () => {
    const binding = SHORTCUT_BINDING_SCHEMA.parse(['RightCommand']);

    expect(shortcutBindingMatchesPressed(binding, ['RightCommand'])).toBe(true);
    expect(shortcutBindingMatchesPressed(binding, ['LeftCommand'])).toBe(false);
  });

  it('左右同时绑定是两键组合，不是任一侧', () => {
    const binding = SHORTCUT_BINDING_SCHEMA.parse(['LeftCommand', 'RightCommand']);

    expect(shortcutBindingMatchesPressed(binding, ['LeftCommand'])).toBe(false);
    expect(shortcutBindingMatchesPressed(binding, ['RightCommand'])).toBe(false);
    expect(shortcutBindingMatchesPressed(binding, ['LeftCommand', 'RightCommand'])).toBe(true);
  });
});

describe('SHORTCUT_BINDING_SCHEMA', () => {
  it('支持由任意数量的支持按键组成绑定', () => {
    expect(SHORTCUT_BINDING_SCHEMA.safeParse(['Fn', 'Command', 'Shift', 'A']).success).toBe(true);
  });

  it('拒绝空绑定——口述必须可触发', () => {
    expect(SHORTCUT_BINDING_SCHEMA.safeParse([]).success).toBe(false);
  });

  it('拒绝不在取值域内的键名', () => {
    expect(SHORTCUT_BINDING_SCHEMA.safeParse(['Eject']).success).toBe(false);
  });

  it('拒绝绑定内的重复按键', () => {
    expect(SHORTCUT_BINDING_SCHEMA.safeParse(['Fn', 'Fn']).success).toBe(false);
  });

  it('拒绝把通用修饰键与其单侧键混在同一组合中', () => {
    expect(SHORTCUT_BINDING_SCHEMA.safeParse(['Command', 'LeftCommand']).success).toBe(false);
  });
});

describe('平台支持按键集', () => {
  it('macOS 只接受能可靠上报按下与松开的键', () => {
    expect(shortcutBindingSchemaForPlatform('darwin').safeParse(['CapsLock']).success).toBe(false);
  });

  it('Windows 不接受操作系统不报告的 Fn', () => {
    expect(
      shortcutBindingSchemaForPlatform('win32').safeParse(DEFAULT_VOICE_SHORTCUT).success,
    ).toBe(false);
  });

  it('Windows 接受右 Alt 单键默认绑定，它是 Windows 唯一允许的裸修饰键', () => {
    expect(
      shortcutBindingSchemaForPlatform('win32').safeParse(WINDOWS_DEFAULT_VOICE_SHORTCUT).success,
    ).toBe(true);
    expect(
      shortcutBindingSchemaForPlatform('darwin').safeParse(WINDOWS_DEFAULT_VOICE_SHORTCUT).success,
    ).toBe(false);
  });

  it('两个平台都接受带普通键的单侧物理修饰键组合', () => {
    expect(
      shortcutBindingSchemaForPlatform('darwin').safeParse(['RightCommand', 'A']).success,
    ).toBe(true);
    expect(shortcutBindingSchemaForPlatform('win32').safeParse(['RightControl', 'A']).success).toBe(
      true,
    );
  });

  it('拒绝裸修饰键、Windows 键、F12 与 macOS 保留组合', () => {
    for (const binding of [['LeftAlt'], ['RightControl'], ['LeftControl'], ['Shift']] as const) {
      expect(shortcutBindingSchemaForPlatform('win32').safeParse(binding).success).toBe(false);
    }
    for (const binding of [['LeftWindows', 'A'], ['F12'], ['RightControl', 'F12']] as const) {
      expect(shortcutBindingSchemaForPlatform('win32').safeParse(binding).success).toBe(false);
    }
    for (const binding of [['Command', 'Space'], ['RightCommand'], ['Command', 'Tab']] as const) {
      expect(shortcutBindingSchemaForPlatform('darwin').safeParse(binding).success).toBe(false);
    }
  });

  it('只在显式的 macOS Development 策略下允许左 Command 单键口述', () => {
    const binding = ['LeftCommand'] as const;

    expect(shortcutBindingSchemaForPlatform('darwin').safeParse(binding).success).toBe(false);
    expect(
      shortcutBindingSchemaForPlatform('darwin', {
        allowStandaloneLeftCommand: true,
      }).safeParse(binding).success,
    ).toBe(true);
    expect(
      shortcutBindingSchemaForPlatform('win32', {
        allowStandaloneLeftCommand: true,
      }).safeParse(binding).success,
    ).toBe(false);
  });

  it('拒绝会在普通打字时误触发的无锚点全局绑定', () => {
    for (const binding of [['Space'], ['A'], ['A', 'B']] as const) {
      expect(shortcutBindingSchemaForPlatform('darwin').safeParse(binding).success).toBe(false);
    }

    expect(shortcutBindingSchemaForPlatform('darwin').safeParse(['Option', 'Space']).success).toBe(
      true,
    );
  });
});

it('右 Option 单键只允许显式 macOS Dev，左 Option 不在例外内', () => {
  for (const platform of ['darwin', 'win32'] as const) {
    expect(shortcutBindingSchemaForPlatform(platform).safeParse(['RightOption']).success).toBe(
      false,
    );
    expect(
      shortcutBindingSchemaForPlatform(platform, { allowStandaloneRightOption: true }).safeParse([
        'RightOption',
      ]).success,
    ).toBe(platform === 'darwin');
  }

  expect(
    shortcutBindingSchemaForPlatform('darwin', { allowStandaloneRightOption: true }).safeParse([
      'LeftOption',
    ]).success,
  ).toBe(false);
  for (const binding of [
    ['RightOption', 'RightShift'],
    ['RightOption', 'Space'],
  ]) {
    expect(shortcutBindingSchemaForPlatform('darwin').safeParse(binding).success).toBe(true);
  }
});
