import { describe, expect, it, vi } from 'vitest';

import { confirmPressayFullAccess } from '../../scripts/store/ios-full-access.mjs';

describe('App Store 截图模拟器开启 Pressay 键盘完全访问', () => {
  const title = { type: 'StaticText', AXLabel: 'Allow Full Access for “Pressay” Keyboards?' };
  const button = { type: 'Button', AXLabel: 'Allow', enabled: true, frame: { y: 551 } };
  const alert = [title, button];
  const enabled = [{ AXLabel: 'Allow Full Access', AXValue: '1' }];
  const pause = async () => {};
  const run = (screens: unknown[][], tap = vi.fn()) =>
    confirmPressayFullAccess(() => screens.shift() ?? [], tap, pause);

  it('第一次点击被动画吞掉时，重新定位同一弹窗上的按钮', async () => {
    const moved = { ...button, frame: { y: 553 } };
    const tap = vi.fn();
    await run([alert, [title, moved], enabled], tap);
    expect(tap.mock.calls).toEqual([[button], [moved]]);
  });

  it('确认成功后不重复点击，必须看到开关已开启', async () => {
    const tap = vi.fn();
    await run([alert, [], enabled], tap);
    expect(tap).toHaveBeenCalledTimes(1);
    await expect(run([alert, [{ AXLabel: 'Allow Full Access', AXValue: '0' }]])).rejects.toThrow(
      /开关/u,
    );
  });

  it('不误触其他授权弹窗或禁用按钮，不接受确认前的临时开关值', async () => {
    const tap = vi.fn();
    await expect(
      run(
        [
          enabled,
          [{ ...title, AXLabel: 'Allow Full Access for “Other” Keyboards?' }, button],
          [title, { ...button, enabled: false }],
        ],
        tap,
      ),
    ).rejects.toThrow(/找不到/u);
    expect(tap).not.toHaveBeenCalled();
  });

  it('持续未关闭的弹窗只重试一次，仍然报错', async () => {
    const tap = vi.fn();
    await expect(confirmPressayFullAccess(() => alert, tap, pause)).rejects.toThrow(/未关闭/u);
    expect(tap).toHaveBeenCalledTimes(2);
  });
});
