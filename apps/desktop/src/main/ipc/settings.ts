import { UPDATE_MY_PREFERENCES_REQUEST_SCHEMA } from '@pressay/contracts';
import { z } from 'zod';

import { DESKTOP_DEVICE_SETTINGS_SCHEMA } from '../../shared/device-settings.js';
import { authStore } from '../account/auth-store.js';
import { logger } from '../diagnostics/logger.js';
import { settingsView } from '../settings/settings-view.js';
import { validateLocalShortcut, validateShortcut } from '../shortcuts/shortcut-validation.js';
import { deviceStore, shortcutBindingSchemaForDesktopRuntime } from '../storage/device-store.js';
import type { RegisterInvokeHandler } from './register.js';

// Page patches only accept fields that are explicitly disclosed in the IPC settings.
const DEVICE_PATCH_SCHEMA = DESKTOP_DEVICE_SETTINGS_SCHEMA.partial().strict();
const PREFERENCES_PATCH_SCHEMA = UPDATE_MY_PREFERENCES_REQUEST_SCHEMA.shape.body;
const SETTINGS_PATCH_SCHEMA = z
  .object({
    device: DEVICE_PATCH_SCHEMA.optional(),
    preferences: PREFERENCES_PATCH_SCHEMA.optional(),
  })
  .strict();

export function registerSettingsHandlers(handle: RegisterInvokeHandler): void {
  handle('settings:get', () => settingsView());
  handle('settings:update', (_event, patch: unknown) => {
    const parsed = SETTINGS_PATCH_SCHEMA.safeParse(patch);
    if (!parsed.success) {
      // Throw it out so that the render layer's invoke directly rejects it. Previously, the old settings were returned here.
      // The interface seems to just "change and then go back", but the real reason is that a certain key is not within the value range.
      // Nothing was left behind—such failures can never be traced without a log.
      const reason = describeIssues(parsed.error);
      logger.log('settings', `拒绝非法设置：${reason}`);
      throw new Error(`设置未保存：${reason}`);
    }
    const devicePatch = parsed.data.device;
    const preferencesPatch = parsed.data.preferences;
    // It is preferred to write the local cache and make it effective immediately, then patch the account; if the patch fails, it should remain in the cache and wait for a retrial, so as not to fail the current invocation.
    const apply = (): ReturnType<typeof settingsView> => {
      if (devicePatch) deviceStore.update(devicePatch);
      if (preferencesPatch) void authStore.updatePreferences(preferencesPatch);
      return settingsView();
    };
    const fields = ['voiceShortcut', 'translationShortcut', 'commandShortcut'] as const;
    const changedFields = fields.filter((key) => devicePatch?.[key]);
    if (changedFields.length === 0) return apply();
    const platform = process.platform === 'win32' ? 'win32' : 'darwin';
    for (const field of changedFields) {
      shortcutBindingSchemaForDesktopRuntime(platform).parse(devicePatch![field]);
      const validation = validateLocalShortcut(field, devicePatch![field], {
        ...deviceStore.get(),
        ...devicePatch,
      });
      if (!validation.valid) throw new Error(`快捷键未保存：${validation.reason}`);
    }
    if (platform !== 'win32') return apply();
    return (async () => {
      for (const field of changedFields) {
        const validation = await validateShortcut(field, devicePatch![field], {
          ...deviceStore.get(),
          ...devicePatch,
        });
        if (!validation.valid) throw new Error(`快捷键未保存：${validation.reason}`);
      }
      return apply();
    })();
  });
}

/**
 * Convert the error message from zod into a single line that is easy to read.
 *
 * The most useful parts in the original issue are "which field" and "why", along with other details (error codes, expected complete enumeration).
 * In this setup, only the key points are emphasized.
 */
function describeIssues(error: z.ZodError, prefix?: string): string {
  return error.issues
    .map((issue) => {
      const field = [prefix, ...issue.path].filter(Boolean).join('.');
      return field ? `${field}：${issue.message}` : issue.message;
    })
    .join('；');
}
