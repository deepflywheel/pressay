import { createRequire } from 'node:module';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/**
 * The HarmonyOS entry of react-native-gesture-handler: the RNOH port plus the `topGestureHandlerStateChange`
 * registration it relies on. Without it a Reanimated-driven gesture's first state change throws in the renderer.
 */
const registry = vi.hoisted(() => ({
  customDirectEventTypes: {} as Record<string, { registrationName: string }>,
}));
vi.mock('react-native-gesture-handler/src/handlers/customDirectEventTypes', () => registry);
vi.mock('@react-native-ohos/react-native-gesture-handler', () => ({
  GestureDetector: 'GestureDetector',
  GestureHandlerRootView: 'GestureHandlerRootView',
}));

describe('HarmonyOS react-native-gesture-handler entry', () => {
  it('registers the state change event and re-exports the RNOH port', async () => {
    // Loaded by a computed path so tsc does not follow the stub into the gesture handler's TypeScript sources.
    const stub = '../../harmony/js-stubs/react-native-gesture-handler.js';
    const entry: unknown = await import(/* @vite-ignore */ stub);
    expect(registry.customDirectEventTypes.topGestureHandlerStateChange).toEqual({
      registrationName: 'onGestureHandlerStateChange',
    });
    expect(entry).toMatchObject({
      GestureDetector: 'GestureDetector',
      GestureHandlerRootView: 'GestureHandlerRootView',
    });
  });

  it('is what the HarmonyOS Metro config resolves the package to', () => {
    const mobileRoot = path.resolve(import.meta.dirname, '../..');
    const source = createRequire(import.meta.url)('node:fs').readFileSync(
      path.join(mobileRoot, 'metro.harmony.config.js'),
      'utf8',
    ) as string;
    expect(source).toMatch(
      /'react-native-gesture-handler': path\.join\(stubs, 'react-native-gesture-handler\.js'\)/u,
    );
  });
});
