import { createRequire } from 'node:module';
import path from 'node:path';
import { runtimeArtifacts } from '../runtime/desktop-artifacts.js';

import type { BrowserWindow } from 'electron';

import { getRuntimeProfile, isHostNeutralRuntime } from '../runtime/runtime-profile.js';
import { logger } from '../diagnostics/logger.js';

/**
 * The only redemption point for the capsule window "Pressay does not activate upon clicking" (runtime process and window).
 *
 * The `type: 'panel'` of Electron only sets inactive bits on the getter of styleMask, on the WindowServer side.
 * The "Prevent Activation" flag has never been set: click the checkbox to activate the application, and the open Hub will be placed over the target application.
 * Here, the N-API module for native/mac-panel is loaded. Mark the window with that tag directly.
 *
 * This issue only occurs on macOS, and this module is only available on macOS. The host-neutral Profile does not affect the host window system.
 * Same discipline as the helper dummy. The module is missing, but it's not fatal—the product will still work, just returning to the old behavior that was activated.
 * However, diagnostic events must be recorded; otherwise, the symptom of the package missing this file will be "Hub popped up again" instead of any error message.
 */

export interface PanelActivationBinding {
  setPreventsActivation(handle: Buffer, prevents: boolean): boolean;
  inspect(handle: Buffer): PanelActivationInspection;
}

export interface PanelActivationInspection {
  readonly preventsActivation: boolean | null;
  readonly hasTitledStyle: boolean;
  readonly hasNonactivatingPanelMask: boolean;
  readonly isNSPanel: boolean;
  readonly className: string;
}

/** applied: Marked as applied; unsupported: This macOS does not support this private method; unavailable: Module loading failed; skipped: Not applicable. */
export type PanelActivationOutcome = 'applied' | 'unsupported' | 'unavailable' | 'skipped';

export interface PanelActivationDependencies {
  readonly platform: NodeJS.Platform;
  readonly hostNeutral: () => boolean;
  readonly modulePath: () => string;
  readonly loadBinding: (modulePath: string) => PanelActivationBinding;
  readonly warn: (eventName: string) => void;
}

const require = createRequire(import.meta.url);

export const PANEL_ACTIVATION_MODULE_NAME = 'pressay-panel-activation.node';

/**
 * The relative path segment of the module output to the desktop artifacts; exported to the host scenario, similar to helperBinaryRelativePath:
 * A test case that causes the path to drift by copying it itself.
 */
export function panelActivationModuleRelativePath(): readonly string[] {
  return ['native', 'mac-panel', PANEL_ACTIVATION_MODULE_NAME];
}

/** Build artifacts used in development mode for desktop; after packaging, they are placed in the same directory as the helper. */
export function resolvePanelActivationModulePath(): string {
  if (getRuntimeProfile().kind === 'production') {
    return path.join(process.resourcesPath, 'native', PANEL_ACTIVATION_MODULE_NAME);
  }
  return path.join(runtimeArtifacts, ...panelActivationModuleRelativePath());
}

export function createPanelActivation(dependencies: PanelActivationDependencies): {
  preventWindowActivation(window: BrowserWindow): PanelActivationOutcome;
} {
  let binding: PanelActivationBinding | null | undefined;

  function loadOnce(): PanelActivationBinding | null {
    if (binding !== undefined) return binding;
    try {
      binding = dependencies.loadBinding(dependencies.modulePath());
    } catch {
      binding = null;
      dependencies.warn('desktop.surface.panel_activation.unavailable');
    }
    return binding;
  }

  return {
    preventWindowActivation(window) {
      if (dependencies.platform !== 'darwin' || dependencies.hostNeutral()) return 'skipped';
      const loaded = loadOnce();
      if (!loaded) return 'unavailable';
      if (loaded.setPreventsActivation(window.getNativeWindowHandle(), true)) return 'applied';
      dependencies.warn('desktop.surface.panel_activation.unsupported');
      return 'unsupported';
    },
  };
}

const panelActivation = createPanelActivation({
  platform: process.platform,
  hostNeutral: isHostNeutralRuntime,
  modulePath: resolvePanelActivationModulePath,
  loadBinding: (modulePath) => require(modulePath) as PanelActivationBinding,
  warn: (eventName) => logger.event('warn', { eventName }),
});

export function preventWindowActivation(window: BrowserWindow): PanelActivationOutcome {
  return panelActivation.preventWindowActivation(window);
}
