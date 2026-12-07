import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, describe, expect, it, vi } from 'vitest';

/**
 * The HarmonyOS TrueSheet stand-in: an overlay (HeroUI dialog, toast, menu) that mounts while a sheet is up must
 * open a later Modal of its own, or the sheet's Modal covers it.
 */
const probe = vi.hoisted(() => ({
  backHandlers: [] as (() => boolean | null | undefined)[],
  emitted: [] as string[],
}));

vi.mock('react-native', async () => {
  const ReactModule = await import('react');
  const host =
    (name: string) =>
    ({ children, ...props }: { children?: React.ReactNode }) =>
      ReactModule.createElement(name, props, children);
  const dispatchBack = () => {
    for (let i = probe.backHandlers.length - 1; i >= 0; i--) if (probe.backHandlers[i]?.()) return;
    probe.emitted.push('exitApp');
  };
  return {
    Modal: host('Modal'),
    View: host('View'),
    Pressable: host('Pressable'),
    KeyboardAvoidingView: host('KeyboardAvoidingView'),
    StyleSheet: { create: <T,>(styles: T) => styles, absoluteFill: {} },
    useWindowDimensions: () => ({ width: 400, height: 800 }),
    BackHandler: {
      addEventListener: (_name: string, handler: () => boolean) => {
        probe.backHandlers.push(handler);
        return {
          remove: () => probe.backHandlers.splice(probe.backHandlers.indexOf(handler), 1),
        };
      },
    },
    DeviceEventEmitter: {
      emit: (name: string) => {
        probe.emitted.push(name);
        if (name === 'hardwareBackPress') dispatchBack();
      },
    },
  };
});
vi.mock('react-native-reanimated', () => ({ useSharedValue: (value: number) => ({ value }) }));
vi.mock('react-native-gesture-handler', async () => {
  const ReactModule = await import('react');
  return {
    GestureHandlerRootView: ({ children }: { children?: React.ReactNode }) =>
      ReactModule.createElement('GestureHandlerRootView', null, children),
  };
});

// The stand-ins are plain JS modules mapped in only by metro.harmony.config.js.
import * as stub from '../../harmony/js-stubs/react-native-true-sheet/index.js';

const { TrueSheet, TrueSheetOverlay } = stub as unknown as {
  TrueSheet: React.ForwardRefExoticComponent<
    {
      children?: React.ReactNode;
      dismissible?: boolean;
      onDidDismiss?: () => void;
    } & React.RefAttributes<{
      present(): Promise<void>;
      dismiss(): Promise<void>;
    }>
  >;
  TrueSheetOverlay: (props: { children?: React.ReactNode }) => React.JSX.Element;
};

type Handle = { present(): Promise<void>; dismiss(): Promise<void> };

function Harness({
  sheet,
  overlay,
  onBack,
  onDidDismiss,
}: {
  sheet: React.RefObject<Handle | null>;
  overlay: boolean;
  onBack?: () => boolean;
  onDidDismiss?: () => void;
}): React.JSX.Element {
  return (
    <>
      <TrueSheet ref={sheet} onDidDismiss={onDidDismiss}>
        <Content label="sheet" />
      </TrueSheet>
      {overlay ? (
        <TrueSheetOverlay>
          <Content label="alert" onBack={onBack} />
        </TrueSheetOverlay>
      ) : null}
    </>
  );
}

/** Registers a back handler the way HeroUI's dialog content does. */
function Content({ label, onBack }: { label: string; onBack?: () => boolean }): React.JSX.Element {
  React.useEffect(() => {
    if (!onBack) return;
    probe.backHandlers.push(onBack);
    return () => {
      probe.backHandlers.splice(probe.backHandlers.indexOf(onBack), 1);
    };
  }, [onBack]);
  return React.createElement('Text', null, label);
}

let renderer: ReactTestRenderer | null = null;

afterEach(() => {
  act(() => renderer?.unmount());
  renderer = null;
  probe.backHandlers.length = 0;
  probe.emitted.length = 0;
});

function modalOf(label: string) {
  return renderer!.root
    .findAll((node) => (node.type as unknown) === 'Modal')
    .find((modal) => modal.findAll((node) => node.children.includes(label)).length > 0);
}

describe('HarmonyOS TrueSheetOverlay', () => {
  it('renders in place while no sheet is up', () => {
    const sheet = React.createRef<Handle>();
    act(() => {
      renderer = create(<Harness overlay sheet={sheet} />);
    });
    expect(modalOf('alert')).toBeUndefined();
    expect(renderer!.root.findAll((node) => node.children.includes('alert'))).not.toHaveLength(0);
  });

  it('opens its own Modal after the sheet when it mounts over a presented sheet', async () => {
    const sheet = React.createRef<Handle>();
    act(() => {
      renderer = create(<Harness overlay={false} sheet={sheet} />);
    });
    await act(async () => {
      void sheet.current!.present();
    });
    act(() => renderer!.update(<Harness overlay sheet={sheet} />));

    const modals = renderer!.root.findAll((node) => (node.type as unknown) === 'Modal');
    const alert = modalOf('alert');
    expect(alert?.props.visible).toBe(true);
    expect(alert?.props.transparent).toBe(true);
    // Shown after the sheet's Modal, so the system stacks it above.
    expect(modals.indexOf(alert!)).toBeGreaterThan(modals.indexOf(modalOf('sheet')!));
  });

  it('stays lifted when the sheet underneath closes first', async () => {
    const sheet = React.createRef<Handle>();
    act(() => {
      renderer = create(<Harness overlay={false} sheet={sheet} />);
    });
    await act(async () => {
      void sheet.current!.present();
    });
    act(() => renderer!.update(<Harness overlay sheet={sheet} />));
    await act(async () => {
      await sheet.current!.dismiss();
    });
    expect(modalOf('alert')?.props.visible).toBe(true);
  });

  it("forwards back to the overlay's own handler", async () => {
    const sheet = React.createRef<Handle>();
    const onBack = vi.fn(() => true);
    const onDidDismiss = vi.fn();
    act(() => {
      renderer = create(<Harness onDidDismiss={onDidDismiss} overlay={false} sheet={sheet} />);
    });
    await act(async () => {
      void sheet.current!.present();
    });
    act(() =>
      renderer!.update(
        <Harness onBack={onBack} onDidDismiss={onDidDismiss} overlay sheet={sheet} />,
      ),
    );
    await act(async () => {
      modalOf('alert')!.props.onRequestClose();
    });
    expect(onBack).toHaveBeenCalledOnce();
    expect(onDidDismiss).not.toHaveBeenCalled();
    expect(probe.emitted).not.toContain('exitApp');
  });

  it('closes the sheet underneath when the overlay does not handle back', async () => {
    vi.useFakeTimers();
    try {
      const sheet = React.createRef<Handle>();
      const onDidDismiss = vi.fn();
      act(() => {
        renderer = create(<Harness onDidDismiss={onDidDismiss} overlay={false} sheet={sheet} />);
      });
      await act(async () => {
        void sheet.current!.present();
      });
      act(() => renderer!.update(<Harness onDidDismiss={onDidDismiss} overlay sheet={sheet} />));
      act(() => {
        modalOf('alert')!.props.onRequestClose();
        vi.runAllTimers();
      });
      expect(onDidDismiss).toHaveBeenCalledOnce();
      expect(probe.emitted).not.toContain('exitApp');
    } finally {
      vi.useRealTimers();
    }
  });
});
