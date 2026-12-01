import { type DesktopDeviceFile } from '../storage/device-file.js';
import { expandShortcutBindingSides } from '../../shared/shortcuts.js';

import type { ShortcutField, ShortcutValidation } from '../../shared/ipc-contract.js';
import { deviceStore, shortcutBindingSchemaForDesktopRuntime } from '../storage/device-store.js';
import { nativeHelper } from '../system/native-helper.js';

const fields: readonly ShortcutField[] = [
  'voiceShortcut',
  'translationShortcut',
  'commandShortcut',
];

/** Input validation is performed only, and the same criteria are reused for saving; external occupation is only reported as the platform has detected it. */
export function validateLocalShortcut(
  field: ShortcutField,
  binding: unknown,
  device: DesktopDeviceFile = deviceStore.get(),
): ShortcutValidation {
  if (!fields.includes(field)) return { valid: false, reason: 'invalid' };
  const platform = process.platform === 'win32' ? 'win32' : 'darwin';
  const parsed = shortcutBindingSchemaForDesktopRuntime(platform).safeParse(binding);
  if (!parsed.success) {
    const reasons = parsed.error.issues.flatMap((issue) =>
      issue.code === 'custom' ? [issue.params?.['shortcutReason']] : [],
    );
    const reason = reasons.includes('reserved')
      ? 'reserved'
      : reasons.includes('modifier')
        ? 'modifier'
        : reasons.includes('anchor')
          ? 'anchor'
          : reasons.includes('unsupported')
            ? 'unsupported'
            : 'invalid';
    return { valid: false, reason };
  }
  for (const other of fields) {
    const existing = device[other];
    if (other === field || !existing) continue;
    if (
      expandShortcutBindingSides(parsed.data).some((left) =>
        expandShortcutBindingSides(existing).some(
          (right) => left.length === right.length && left.every((key) => right.includes(key)),
        ),
      )
    ) {
      return { valid: false, reason: 'conflict', conflictField: other };
    }
  }
  return { valid: true };
}

export async function validateShortcut(
  field: ShortcutField,
  binding: unknown,
  device: DesktopDeviceFile = deviceStore.get(),
): Promise<ShortcutValidation> {
  const local = validateLocalShortcut(field, binding, device);
  if (!local.valid) return local;
  const platform = process.platform === 'win32' ? 'win32' : 'darwin';
  if (platform === 'win32') {
    const parsed = shortcutBindingSchemaForDesktopRuntime(platform).parse(binding);
    const availability = await nativeHelper.checkKeyBinding(parsed);
    if (availability.checked && !availability.available)
      return { valid: false, reason: 'occupied' };
  }
  return { valid: true };
}
