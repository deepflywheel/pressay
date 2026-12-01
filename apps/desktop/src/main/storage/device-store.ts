import { EventEmitter } from 'node:events';

import { LOCAL_FILE } from '@pressay/local-storage';
import { RUNTIME_PROFILE_DEFINITION } from '@runtime-profile-definition';

import type { RuntimeProfileName } from '../runtime/runtime-profile.js';
import { DESKTOP_DEVICE_FILE_SCHEMA, type DesktopDeviceFile } from './device-file.js';
import { migrateOnboardingProgress } from '../../shared/onboarding-flow.js';
import {
  expandShortcutBindingSides,
  DEFAULT_VOICE_SHORTCUT,
  shortcutBindingSchemaForPlatform,
  WINDOWS_DEFAULT_VOICE_SHORTCUT,
  type ShortcutBinding,
  type ShortcutPlatform,
} from '../../shared/shortcuts.js';

import { deviceFilePath, readJsonFile, writeJsonFileAtomic } from './local-data.js';

/**
 * Device-level preferences `device.json` (storage desktop variant).
 *
 * Only hardware and system integration remaining: shortcut keys, microphone, audio, login items, Dock, diagnostic switches, and native interface language support.
 * The consistency of features across devices (spoken language, output language, retention period, platform boot state, etc.) is determined by account preferences `account.json`.
 * Not here.
 *
 * Write in rhythm: Make changes as needed; multiple changes within 200 ms are combined into one.
 * Exiting in `flush()`. Fields are set back to their default values according to the schema; unknown fields are passed through unchanged. Container-level corruption is isolated by local-data.
 */
const WRITE_COALESCE_MS = 200;

/** MacOS Dev uses separate physical keys, allowing the official version that was originally bound to run alongside it. */
export const MACOS_DEVELOPMENT_DEFAULT_VOICE_SHORTCUT: ShortcutBinding = ['RightOption'];

export function shortcutBindingSchemaForDesktopRuntime(
  platform: ShortcutPlatform,
  profile: RuntimeProfileName = RUNTIME_PROFILE_DEFINITION.kind,
) {
  return shortcutBindingSchemaForPlatform(platform, {
    allowStandaloneRightOption: platform === 'darwin' && profile === 'development',
  });
}

function currentPlatform(): ShortcutPlatform {
  return process.platform === 'win32' ? 'win32' : 'darwin';
}

export function platformDefaultDictateShortcut(
  platform: ShortcutPlatform = currentPlatform(),
): ShortcutBinding {
  if (platform === 'win32') return WINDOWS_DEFAULT_VOICE_SHORTCUT;
  return RUNTIME_PROFILE_DEFINITION.kind === 'development'
    ? MACOS_DEVELOPMENT_DEFAULT_VOICE_SHORTCUT
    : DEFAULT_VOICE_SHORTCUT;
}

/** Shortcut keys are verified by the platform; invalid ones (including missing ones) will return to the platform's default settings instead of invalidating the entire setup. */
function deviceFileSchema(platform: ShortcutPlatform) {
  return DESKTOP_DEVICE_FILE_SCHEMA.extend({
    translationShortcut: shortcutBindingSchemaForDesktopRuntime(platform)
      .nullable()
      .catch(
        platform === 'win32'
          ? ['RightAlt', 'RightShift']
          : RUNTIME_PROFILE_DEFINITION.kind === 'development'
            ? DEV_BINDINGS.translationShortcut
            : ['Fn', 'LeftShift'],
      ),
    commandShortcut: shortcutBindingSchemaForDesktopRuntime(platform)
      .nullable()
      .catch(
        platform === 'win32'
          ? ['RightAlt', 'Space']
          : RUNTIME_PROFILE_DEFINITION.kind === 'development'
            ? DEV_BINDINGS.commandShortcut
            : ['Fn', 'Space'],
      ),
    // Read the old Dev defaults by retaining the left Command first, then migrate; the new saved files still undergo runtime verification.
    voiceShortcut: shortcutBindingSchemaForPlatform(platform, {
      allowStandaloneLeftCommand:
        platform === 'darwin' && RUNTIME_PROFILE_DEFINITION.kind === 'development',
      allowStandaloneRightOption:
        platform === 'darwin' && RUNTIME_PROFILE_DEFINITION.kind === 'development',
    }).catch(platformDefaultDictateShortcut(platform)),
  });
}

const DEV_LEGACY_BINDINGS = {
  voiceShortcut: ['LeftCommand'],
  translationShortcut: ['LeftCommand', 'LeftShift', 'F9'],
  commandShortcut: ['LeftCommand', 'LeftShift', 'F10'],
} satisfies Record<string, ShortcutBinding>;
const DEV_BINDINGS = {
  voiceShortcut: MACOS_DEVELOPMENT_DEFAULT_VOICE_SHORTCUT,
  translationShortcut: ['RightOption', 'RightShift'],
  commandShortcut: ['RightOption', 'Space'],
} satisfies Record<string, ShortcutBinding>;
function sameBinding(left: ShortcutBinding | null, right: ShortcutBinding | null): boolean {
  return Boolean(
    left && right && left.length === right.length && left.every((key) => right.includes(key)),
  );
}
function overlappingBindings(left: ShortcutBinding, right: ShortcutBinding): boolean {
  return expandShortcutBindingSides(left).some((a) =>
    expandShortcutBindingSides(right).some(
      (b) => a.length === b.length && a.every((key) => b.includes(key)),
    ),
  );
}
/** Only default values that have been issued are recognized; custom and explicit null values are not migrated. */
function migrateDevelopmentBindings(device: DesktopDeviceFile): boolean {
  const fields = Object.keys(DEV_BINDINGS) as (keyof typeof DEV_BINDINGS)[];
  const customized = fields.filter(
    (field) =>
      device[field] !== null &&
      !sameBinding(device[field], DEV_BINDINGS[field]) &&
      !sameBinding(device[field], DEV_LEGACY_BINDINGS[field]),
  );
  let changed = false;
  for (const field of fields) {
    if (
      !sameBinding(device[field], DEV_LEGACY_BINDINGS[field]) &&
      !sameBinding(device[field], DEV_BINDINGS[field])
    )
      continue;
    const collides = customized.some(
      (other) => other !== field && overlappingBindings(DEV_BINDINGS[field], device[other]!),
    );
    const next = collides
      ? field === 'voiceShortcut'
        ? DEV_LEGACY_BINDINGS.voiceShortcut
        : null
      : DEV_BINDINGS[field];
    if (next === null ? device[field] !== null : !sameBinding(device[field], next)) {
      if (field === 'voiceShortcut') device.voiceShortcut = next!;
      else device[field] = next;
      changed = true;
    }
  }
  return changed;
}

class DeviceStore extends EventEmitter<{ changed: [DesktopDeviceFile] }> {
  private cache: DesktopDeviceFile | null = null;
  private cachePath: string | null = null;
  private writeTimer: NodeJS.Timeout | null = null;
  private dirty = false;

  private get filePath(): string {
    return deviceFilePath(LOCAL_FILE.device);
  }

  get(): DesktopDeviceFile {
    const filePath = this.filePath;
    if (this.cache && this.cachePath === filePath) return this.cache;
    // Profile should be determined before the first reading; it is still necessary to avoid switching between the test and explicit Profile when moving to the previous directory.
    // The singleton cache is mistakenly treated as new directory content. If there is a merge window in the old directory, write back to its own path first.
    if (this.cachePath !== filePath) this.flush();
    const schema = deviceFileSchema(currentPlatform());
    const read = readJsonFile(filePath, 'object', schema);
    this.cache = read.kind === 'ok' ? read.value : schema.parse({});
    const progress = migrateOnboardingProgress(this.cache);
    const progressMigrated = this.cache.onboardingFlowVersion !== progress.onboardingFlowVersion;
    Object.assign(this.cache, progress);
    const migrated =
      currentPlatform() === 'darwin' &&
      RUNTIME_PROFILE_DEFINITION.kind === 'development' &&
      migrateDevelopmentBindings(this.cache);
    // During migration, retain the original oral binding; disable conflicting new entries by default, and do not overwrite the old keys.
    const same = (a: ShortcutBinding | null, b: ShortcutBinding | null) =>
      a &&
      b &&
      expandShortcutBindingSides(a).some((left) =>
        expandShortcutBindingSides(b).some(
          (right) => left.length === right.length && left.every((key) => right.includes(key)),
        ),
      );
    if (same(this.cache.voiceShortcut, this.cache.translationShortcut))
      this.cache.translationShortcut = null;
    if (
      same(this.cache.voiceShortcut, this.cache.commandShortcut) ||
      same(this.cache.translationShortcut, this.cache.commandShortcut)
    )
      this.cache.commandShortcut = null;
    this.cachePath = filePath;
    if (migrated || progressMigrated) this.scheduleWrite();
    return this.cache;
  }

  update(patch: Partial<DesktopDeviceFile>): DesktopDeviceFile {
    const platform = currentPlatform();
    const next = deviceFileSchema(platform).parse({ ...this.get(), ...patch });
    // The illegal shortcut keys in the patch cannot be caught and are silently changed to the default value: The caller must verify it first (register.ts), but this method is used as a fallback.
    if (patch.voiceShortcut !== undefined) {
      shortcutBindingSchemaForDesktopRuntime(platform).parse(patch.voiceShortcut);
    }
    for (const key of ['translationShortcut', 'commandShortcut'] as const) {
      if (patch[key]) shortcutBindingSchemaForDesktopRuntime(platform).parse(patch[key]);
    }
    const bindings = [next.voiceShortcut, next.translationShortcut, next.commandShortcut].filter(
      (x): x is ShortcutBinding => x !== null,
    );
    for (let i = 0; i < bindings.length; i++)
      for (let j = i + 1; j < bindings.length; j++) {
        const left = bindings[i]!,
          right = bindings[j]!;
        if (
          expandShortcutBindingSides(left).some((a) =>
            expandShortcutBindingSides(right).some(
              (b) => a.length === b.length && a.every((key) => b.includes(key)),
            ),
          )
        )
          throw new Error('快捷键与其他模式冲突');
      }
    this.cache = next;
    this.scheduleWrite();
    this.emit('changed', next);
    return next;
  }

  private scheduleWrite(): void {
    this.dirty = true;
    if (this.writeTimer) return;
    this.writeTimer = setTimeout(() => {
      this.writeTimer = null;
      this.flush();
    }, WRITE_COALESCE_MS);
  }

  /** Write down any changes that remain in the merged window immediately; call this function before exiting. */
  flush(): void {
    if (this.writeTimer) {
      clearTimeout(this.writeTimer);
      this.writeTimer = null;
    }
    if (!this.dirty || !this.cache) return;
    this.dirty = false;
    writeJsonFileAtomic(this.cachePath ?? this.filePath, this.cache, { pretty: true });
  }
}

export const deviceStore = new DeviceStore();
