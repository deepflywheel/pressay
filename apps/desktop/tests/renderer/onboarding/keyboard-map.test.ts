import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { describe, expect, it } from 'vitest';

import { KeyboardMap, keyboardMapShows } from '../../../src/renderer/onboarding/keyboard-map.js';

describe('Onboarding 快捷键键盘图', () => {
  it('绑定是平台推荐键才画局部键盘图，改成别的键只放大展示键帽', () => {
    expect(keyboardMapShows(['Fn'], 'darwin')).toBe(true);
    expect(keyboardMapShows(['LeftCommand'], 'darwin')).toBe(false);
    expect(keyboardMapShows(['Fn', 'LeftShift'], 'darwin')).toBe(false);
    expect(keyboardMapShows(['RightAlt'], 'win32')).toBe(true);
    expect(keyboardMapShows(['RightControl', 'RightShift'], 'win32')).toBe(false);
    expect(keyboardMapShows(['LeftAlt'], 'win32')).toBe(false);
    expect(keyboardMapShows(['Fn'], 'linux')).toBe(false);
  });

  it('Dev 左 Command 默认在未按下时就显示为绑定键', () => {
    const markup = renderToStaticMarkup(
      createElement(KeyboardMap, {
        binding: ['LeftCommand'],
        pressedKeys: [],
        platform: 'darwin',
      }),
    );

    expect(markup).toMatch(/data-key="LeftCommand" data-state="bound"/);
    expect(markup).toContain('>command</span>');
  });

  it('收到物理 LeftCommand 按下状态后立即显示 pressed 动画态', () => {
    const markup = renderToStaticMarkup(
      createElement(KeyboardMap, {
        binding: ['LeftCommand'],
        pressedKeys: ['LeftCommand'],
        platform: 'darwin',
      }),
    );

    expect(markup).toMatch(/data-key="LeftCommand" data-state="pressed"/);
    expect(markup).toContain('translateY(1px)');
  });

  it('通用 Command 绑定也会映射到图上的物理左 Command', () => {
    const markup = renderToStaticMarkup(
      createElement(KeyboardMap, {
        binding: ['Command'],
        pressedKeys: [],
        platform: 'darwin',
      }),
    );

    expect(markup).toMatch(/data-key="LeftCommand" data-state="bound"/);
  });
});
