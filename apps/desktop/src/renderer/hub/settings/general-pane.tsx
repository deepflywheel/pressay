import { useEffect, useState, type ReactNode } from 'react';

import {
  findLanguage,
  MAX_SPOKEN_LANGUAGES,
  resolveSpokenLanguages,
  type DisplayLocale,
} from '@pressay/contracts';
import { type ShortcutBinding } from '../../../shared/shortcuts.js';

import type {
  DesktopSettingsPatch,
  DesktopSettingsView,
  ShortcutField,
} from '../../../shared/ipc-contract.js';
import { defaultSettingsView } from '../../shared/settings-view.js';
import { bridge, useBridgeState } from '../../shared/bridge.js';
import { SettingRow, SettingSection, Switch } from './setting-row.js';
import { ShortcutKeys } from '../../shared/shortcut-keys.js';
import { LanguagePicker } from '../../shared/language-picker.js';
import { MicrophonePicker } from '../../shared/microphone-picker.js';
import { DISPLAY_LOCALE_NATIVE_NAMES, localeTag } from '../../../shared/i18n.js';
import { useDesktopLocalization } from '../../shared/i18n.js';
import { ShortcutRecorder } from '../../shared/shortcut-recorder.js';

import { PickerButton, Select, ValueBox } from './controls.js';
import { TranslationTarget } from './translation-target.js';
import { PrivacySection } from './privacy-section.js';

/**
 * The name of the language should be written in the language itself, without translating it to the interface language.
 * `noLocalize` is not optional: The document translator will scan the DOM text without blocking it, and these three items will become
 * English / Simplified Chinese / Traditional Chinese, those who don't understand English may have difficulty finding their own language.
 */
const LOCALE_OPTIONS = [
  { value: 'en-US', label: DISPLAY_LOCALE_NATIVE_NAMES['en-US'], noLocalize: true },
  { value: 'zh-CN', label: DISPLAY_LOCALE_NATIVE_NAMES['zh-CN'], noLocalize: true },
  { value: 'zh-TW', label: DISPLAY_LOCALE_NATIVE_NAMES['zh-TW'], noLocalize: true },
] as const;
/** The first position of the selector is fixed to "Follow System", which is the default setting at the factory; see the localization rules. */
const FOLLOW_SYSTEM_LOCALE = 'system';

/** The display box can accommodate a maximum of two language names; the rest should be included in `+N`—anything more would result in truncated text, making it difficult for anyone to read. */
const VISIBLE_TARGETS = 2;

/**
 * Set the partition.
 *
 * The first four groups of seven lines, each line is immediately effective; the privacy group is placed at the end. The number of settings itself is a statement: every additional switch adds another option.
 * It's equivalent to admitting that "we didn't think this through, so let you make the decision"; setting an ineffective switch is even worse, as it's just lying.
 * Permissions are not available here, as the issue of missing permissions is a blocking problem that needs to be resolved immediately. It falls under the category of boot process and runtime notifications.
 * No additional explanations below: Each line of the text already specifies what it refers to. If there is any need for clarification, please include it in the selector after opening the text.
 */
export function GeneralPane({ onOpenHistory }: { onOpenHistory(): void }): ReactNode {
  const { locale, t } = useDesktopLocalization();
  const platform = bridge().app.getPlatform();
  const settings = useBridgeState<DesktopSettingsView>(
    (api) => api.settings.get(),
    (api, listener) => api.settings.onChanged(listener),
    defaultSettingsView(platform),
  );
  const { device, preferences } = settings;

  const [micPickerOpen, setMicPickerOpen] = useState(false);
  const [spokenPickerOpen, setSpokenPickerOpen] = useState(false);
  const [audioInputs, setAudioInputs] = useState<MediaDeviceInfo[]>([]);

  // Only the device list needs to be fetched asynchronously; which one is displayed is derived from it and the settings, without saving a separate state.
  useEffect(() => {
    void navigator.mediaDevices
      .enumerateDevices()
      .then((devices) => setAudioInputs(devices.filter((device) => device.kind === 'audioinput')))
      .catch(() => setAudioInputs([]));
  }, []);

  const update = async (patch: DesktopSettingsPatch): Promise<void> => {
    await bridge().settings.update(patch);
  };

  // Retain the empty selection state, with the default description sharing product parsing; do not write the default item back to the account.
  const spoken = preferences.spokenLanguages;
  const microphone = microphoneSelection(device.microphoneDeviceId, audioInputs, (value) =>
    t('settings.auto_device', { value }),
  );

  return (
    <div className="mx-auto flex w-full max-w-[700px] flex-col gap-8 pb-2">
      <SettingSection title="键盘快捷键">
        <ShortcutRow
          field="voiceShortcut"
          title={t('modes.dictation')}
          binding={device.voiceShortcut}
          onChange={(binding) => update({ device: { voiceShortcut: binding } })}
        />
        <ShortcutRow
          field="translationShortcut"
          title={t('modes.translation')}
          binding={device.translationShortcut ?? []}
          onChange={(binding) => update({ device: { translationShortcut: binding } })}
        />
        <ShortcutRow
          field="commandShortcut"
          title={t('modes.command')}
          binding={device.commandShortcut ?? []}
          onChange={(binding) => update({ device: { commandShortcut: binding } })}
        />
      </SettingSection>

      <SettingSection title="语言">
        <SettingRow title="界面语言">
          <Select
            // Explicit selection that takes effect immediately: Local override → Account language → Follow system.
            value={device.localeOverride ?? preferences.locale ?? FOLLOW_SYSTEM_LOCALE}
            options={[
              {
                value: FOLLOW_SYSTEM_LOCALE,
                label: t('locale.follow_system', {
                  value: localeNativeName(settings.systemLocale),
                }),
              },
              ...LOCALE_OPTIONS,
            ]}
            onChange={(value) => {
              // Explicitly choose to write both local overrides and account preferences; "Follow the system" only clears local overrides, not writing language to the account (the localization rules).
              const locale = LOCALE_OPTIONS.find((option) => option.value === value)?.value ?? null;
              void update(
                locale === null
                  ? { device: { localeOverride: null } }
                  : { device: { localeOverride: locale }, preferences: { locale } },
              );
            }}
          />
        </SettingRow>

        <SettingRow title="常用口述语言">
          <ValueBox
            value={
              spoken.length === 0
                ? t('language.default', {
                    languages: formatLanguageList(locale, resolveSpokenLanguages(spoken)),
                  })
                : formatLanguageList(locale, spoken.slice(0, VISIBLE_TARGETS))
            }
            overflowCount={Math.max(0, spoken.length - VISIBLE_TARGETS)}
            onClick={() => setSpokenPickerOpen(true)}
          />
        </SettingRow>

        <SettingRow title={t('punctuation.title')}>
          <Select
            value={preferences.punctuationStyle ?? 'smart'}
            options={(['smart', 'omitFinalPeriod', 'full'] as const).map((value) => ({
              value,
              label: t(`punctuation.${value}`),
              description: t(`punctuation.${value}_hint`),
            }))}
            description={t('punctuation.scope')}
            onChange={(punctuationStyle) => update({ preferences: { punctuationStyle } })}
          />
        </SettingRow>

        <SettingRow title={t('modes.target')}>
          <TranslationTarget
            languages={preferences.translationLanguages}
            renderTrigger={({ label, summary, onPress }) => (
              <PickerButton label={label} onPress={onPress}>
                {summary}
              </PickerButton>
            )}
          />
        </SettingRow>
      </SettingSection>

      <SettingSection title="音频">
        <SettingRow title="麦克风">
          <ValueBox value={microphone} onClick={() => setMicPickerOpen(true)} />
        </SettingRow>
        <SettingRow title="交互声音">
          <Switch
            checked={device.interactionSounds}
            onChange={(next) => update({ device: { interactionSounds: next } })}
          />
        </SettingRow>
        <SettingRow title={t('settings.mute_background_audio')}>
          <Switch
            checked={device.muteBackgroundAudio}
            onChange={(next) => update({ device: { muteBackgroundAudio: next } })}
          />
        </SettingRow>
      </SettingSection>

      <SettingSection title="应用行为">
        <SettingRow title="登录时启动应用">
          <Switch
            checked={device.launchAtLogin}
            onChange={(next) => update({ device: { launchAtLogin: next } })}
          />
        </SettingRow>
        {platform === 'darwin' ? (
          <SettingRow title="在 Dock 中显示应用">
            <Switch
              checked={device.showInDock}
              onChange={(next) => update({ device: { showInDock: next } })}
            />
          </SettingRow>
        ) : null}
      </SettingSection>

      <PrivacySection
        preferred={preferences.speechProvider}
        onSelect={(speechProvider) => update({ preferences: { speechProvider } })}
        onOpenHistory={onOpenHistory}
      />

      <LanguagePicker
        open={spokenPickerOpen}
        title="常用口述语言"
        description={t('settings.spoken_limit', { count: MAX_SPOKEN_LANGUAGES })}
        selected={spoken}
        max={MAX_SPOKEN_LANGUAGES}
        onClose={() => setSpokenPickerOpen(false)}
        onChange={(next) => update({ preferences: { spokenLanguages: next } })}
      />

      <MicrophonePicker
        open={micPickerOpen}
        onClose={() => setMicPickerOpen(false)}
        selectedDeviceId={device.microphoneDeviceId}
        onSelect={(next) => {
          void update({ device: { microphoneDeviceId: next } });
          setMicPickerOpen(false);
        }}
      />
    </div>
  );
}

/**
 * Report the actual device even when no device is specified: write it in the parentheses of the selection box, and place it on the same line as other selection entries.
 * Do not leave blank lines at the end of the selection box, instead, expand the box.
 */
function microphoneSelection(
  deviceId: string | null,
  devices: readonly MediaDeviceInfo[],
  autoWithDevice: (value: string) => string,
): string {
  if (deviceId) {
    return devices.find((device) => device.deviceId === deviceId)?.label ?? '已选设备';
  }
  const systemDefault = devices[0]?.label
    .replace(/^(?:default|默认)\s*-\s*/i, '')
    .replace(/\s*\((?:built-in|内建|内置)\)\s*$/i, '')
    .trim();
  return systemDefault ? autoWithDevice(systemDefault) : '自动选择';
}

/**
 * The list of languages is connected according to the current locale; only the name of each language is written.
 *
 * Originally, `.join('、')`: The pause mark is a Chinese punctuation mark, and thus appears as `Chinese、English` on the English interface.
 * Language is a parallel item, using a narrow conjunction; the unit short form will omit the separator in simplified Chinese.
 * The delimiter is handed over to `Intl.ListFormat`, and no punctuation marks of any language should appear in the business code.
 */
function formatLanguageList(locale: DisplayLocale, codes: readonly string[]): string {
  const names = codes.map((code) => findLanguage(code)?.native ?? code);
  return new Intl.ListFormat(localeTag(locale), { style: 'narrow', type: 'conjunction' }).format(
    names,
  );
}

/** The "Follow System" item marks the parsing result of the system language, eliminating the confusion of "which system to follow"; it is not an explicit choice that is currently in effect. */
function localeNativeName(locale: DisplayLocale): string {
  return LOCALE_OPTIONS.find((option) => option.value === locale)?.label ?? locale;
}

/**
 * Shortcut recording.
 *
 * During recording, the main process will be suspended; otherwise, the combination of user actions will start the recording immediately.
 * Release only generates candidates, and the binding is updated only after clicking save.
 */
function ShortcutRow({
  field,
  title,
  binding,
  onChange,
}: {
  field: ShortcutField;
  title: string;
  binding: ShortcutBinding;
  onChange: (binding: ShortcutBinding) => Promise<void>;
}): ReactNode {
  const [recorderOpen, setRecorderOpen] = useState(false);
  const { t } = useDesktopLocalization();

  return (
    <>
      <SettingRow title={title}>
        {/* The recording box uses the same Select trigger box as the selection entry below; it doesn't have a down arrow—clicking it triggers button recording, not selecting from a list.
            The keycap is 20px high, and the trigger box is only 36px in height, the same as the adjacent dropdown. */}
        <PickerButton label={title} chevron={false} onPress={() => setRecorderOpen(true)}>
          {binding.length ? (
            <ShortcutKeys binding={binding} variant="light" className="h-5" />
          ) : (
            t('modes.disabled')
          )}
        </PickerButton>
      </SettingRow>

      <ShortcutRecorder
        open={recorderOpen}
        field={field}
        onClose={() => setRecorderOpen(false)}
        onCapture={onChange}
      />
    </>
  );
}
