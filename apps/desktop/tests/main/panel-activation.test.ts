import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/main/runtime/runtime-profile.js', () => ({
  getRuntimeProfile: () => ({ kind: 'development' }),
  isHostNeutralRuntime: () => false,
}));
vi.mock('../../src/main/diagnostics/logger.js', () => ({
  logger: { event: vi.fn() },
}));

const {
  createPanelActivation,
  panelActivationModuleRelativePath,
  resolvePanelActivationModulePath,
} = await import('../../src/main/windows/panel-activation.js');

const handle = Buffer.alloc(8);
const window = { getNativeWindowHandle: () => handle } as never;

function subject(overrides: Partial<Parameters<typeof createPanelActivation>[0]> = {}) {
  const warn = vi.fn();
  const setPreventsActivation = vi.fn(() => true);
  const loadBinding = vi.fn(() => ({ setPreventsActivation, inspect: vi.fn() }));
  const activation = createPanelActivation({
    platform: 'darwin',
    hostNeutral: () => false,
    modulePath: () => '/native/pressay-panel-activation.node',
    loadBinding,
    warn,
    ...overrides,
  });
  return { activation, warn, setPreventsActivation, loadBinding };
}

describe('胶囊窗阻止激活', () => {
  it('macOS 真实宿主下给窗口句柄打标记', () => {
    const { activation, setPreventsActivation, warn } = subject();

    expect(activation.preventWindowActivation(window)).toBe('applied');
    expect(setPreventsActivation).toHaveBeenCalledWith(handle, true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('非 macOS 与宿主中立 Profile 都不触碰宿主窗口系统', () => {
    const windows = subject({ platform: 'win32' });

    expect(windows.activation.preventWindowActivation(window)).toBe('skipped');
    const neutral = subject({ hostNeutral: () => true });

    expect(neutral.activation.preventWindowActivation(window)).toBe('skipped');
    expect(windows.loadBinding).not.toHaveBeenCalled();
    expect(neutral.loadBinding).not.toHaveBeenCalled();
  });

  it('模块缺失只加载一次、记诊断事件、产品继续运行', () => {
    const loadBinding = vi.fn(() => {
      throw new Error('dlopen failed');
    });
    const { activation, warn } = subject({ loadBinding });

    expect(activation.preventWindowActivation(window)).toBe('unavailable');
    expect(activation.preventWindowActivation(window)).toBe('unavailable');
    expect(loadBinding).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith('desktop.surface.panel_activation.unavailable');
  });

  it('本 macOS 没有私有方法时按不支持记诊断，不伪装成已打标记', () => {
    const { activation, warn } = subject({
      loadBinding: () => ({ setPreventsActivation: () => false, inspect: vi.fn() }),
    });

    expect(activation.preventWindowActivation(window)).toBe('unsupported');
    expect(warn).toHaveBeenCalledWith('desktop.surface.panel_activation.unsupported');
  });

  it('开发态模块路径只有实现那一份，与 helper 产物同一目录纪律', () => {
    expect(panelActivationModuleRelativePath()).toEqual([
      'native',
      'mac-panel',
      'pressay-panel-activation.node',
    ]);
    expect(
      resolvePanelActivationModulePath()
        .replaceAll('\\', '/')
        .endsWith('/native/mac-panel/pressay-panel-activation.node'),
    ).toBe(true);
  });
});
