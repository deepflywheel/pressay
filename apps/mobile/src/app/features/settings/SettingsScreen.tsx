import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Separator } from 'heroui-native';
import {
  MAX_SPOKEN_LANGUAGES,
  TRANSCRIPTION_LANGUAGES,
  resolveSpokenLanguages,
  type GetSpeechProvidersResponse,
} from '@pressay/contracts';

import { useApp } from '../../AppProvider';
import { resolveSystemDisplayLocale, selectPreferences } from '../../../domain/mobile-state';
import { getSpeechProviders, MOBILE_SUPPORTED_PROVIDER_IDS } from '../../../services/api-client';
import { clientActionOf, userFacingErrorKey } from '../../../services/api-error';
import { mobileRuntime } from '../../../native/mobile-runtime';
import { KeyboardsScreen } from './KeyboardsScreen';
import { TranslationLanguagesScreen } from './TranslationLanguagesScreen';
import {
  Button,
  Card,
  CheckList,
  Field,
  PageHeader,
  RadioList,
  Row,
  Screen,
  Sheet,
  TextLink,
} from '../../../ui/primitives';
import { showAlert } from '../../../ui/AlertDialog';
import { useTheme, type Theme } from '../../../ui/theme';
import { Text, translate, useLocale } from '../../../ui/i18n';
import { localizedLanguageName } from '../../../ui/language-display';
import { INTERFACE_LANGUAGE_NAMES } from '../../../ui/language-names.localized';
import { formatList } from '../../../ui/list-format.localized';

type PickerKind = 'interface' | 'spoken' | 'punctuation' | null;

/** Order of writing follows the localization rules: Follow the system → English → Simplified Chinese → Traditional Chinese; terms referring to languages are self-referenced and not translated along with the interface. */
const INTERFACE_LOCALES = ['en-US', 'zh-CN', 'zh-TW'] as const;
/** The client-side code is adapted for the provider; all other IDs in the directory are not displayed, and the code support set cannot be expanded by the server-side directory. */
const MOBILE_SUPPORTED = new Set<string>(MOBILE_SUPPORTED_PROVIDER_IDS);
/** In the interface language radio button, the value of "Follow System" is selected. This is not a language code; selecting it will clear the local overrides. */
const FOLLOW_SYSTEM = 'system';
function useSavePreference() {
  const { updatePreferences } = useApp();
  const locale = useLocale();
  /** PATCH Preference Failure: Action branch follows the contract, not the code branch. */
  const handlePreferenceFailure = (error: unknown) => {
    const title = translate(locale, '设置未保存');
    switch (clientActionOf(error)) {
      case 'reread_then_retry':
        showAlert(title, translate(locale, '可选的服务已更新，请重新选择'));
        return;
      case 'reauth':
      case 'fix_input':
      case 'give_up':
      case 'report_defect':
      case 'restart_flow':
      case 'wait_quota':
        showAlert(title, translate(locale, userFacingErrorKey(error, '请稍后重试')));
        return;
      case 'retry_later':
      case null:
        showAlert(title, translate(locale, '请稍后重试'));
        return;
    }
  };

  // Account preferences will take effect locally first. PATCH failures will be left as pending patches for resending. Only when the server explicitly rejects them will a prompt be displayed.
  const savePreference = (patch: Parameters<typeof updatePreferences>[0]) => {
    updatePreferences(patch).catch((error) => {
      if (
        clientActionOf(error) === 'retry_later' ||
        clientActionOf(error) === null ||
        clientActionOf(error) === 'reauth'
      )
        return;
      handlePreferenceFailure(error);
    });
  };

  return savePreference;
}

export function SettingsScreen({
  initialPage = 'root',
  onBack,
  onOpenHistory,
}: {
  /** The deep link (pressay://keyboards) directly leads to the keyboard page, which is transmitted by the route. */
  initialPage?: 'root' | 'keyboards' | 'translation';
  onBack(): void;
  onOpenHistory(): void;
}): React.JSX.Element {
  const { state, setDisplayLocale } = useApp();
  const savePreference = useSavePreference();
  const locale = useLocale();
  const preferences = selectPreferences(state);
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [picker, setPicker] = useState<PickerKind>(null);
  // Keyboard management is a sub-page under the settings page, not the account details page; it copies the existing conditions of the repository and returns the navigation paradigm.
  const [page, setPage] = useState<'root' | 'keyboards' | 'translation'>(initialPage);
  useEffect(() => {
    setPage(initialPage);
  }, [initialPage]);
  const [query, setQuery] = useState('');
  // "Follow System (X)" appears twice in the main row and selection panel, and must come from the same source.
  // `useLocale()` is the result of the parsing chain (local override → account language → system). Use it as the "system language".
  // When the account language is set on another device, it will be displayed as the system language, resulting in a self-contradiction on the same screen.
  const systemLocale = resolveSystemDisplayLocale();
  // The interface language description for the radio button reads: "Explicit selection effective now: Local overrides take precedence, followed by the language stored in the account (only available when reinstalling or switching devices)."
  // Neither approach is the best way to follow the system. Even when the interface is displayed in the account's language, using the term "follow the system" still seems contradictory.
  const accountLocale = state.account?.preferences?.locale;
  const explicitLocale =
    state.device.localeOverride ??
    (accountLocale && accountLocale in INTERFACE_LANGUAGE_NAMES
      ? (accountLocale as keyof typeof INTERFACE_LANGUAGE_NAMES)
      : null);

  const languages = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return TRANSCRIPTION_LANGUAGES.filter(
      (item) =>
        !needle ||
        item.native.toLocaleLowerCase().includes(needle) ||
        item.english.toLocaleLowerCase().includes(needle) ||
        localizedLanguageName(locale, item.code).toLocaleLowerCase().includes(needle),
    );
  }, [locale, query]);

  const toggleSpokenLanguage = (code: string) => {
    // Empty list: Save using the product's default settings; select and save to make a clear choice, without adding default items.
    const list = preferences.spokenLanguages;
    const next = list.includes(code)
      ? list.filter((item) => item !== code)
      : [...list, code].slice(0, 3);
    savePreference({ spokenLanguages: next });
  };

  const punctuationOptions = [
    {
      value: 'smart',
      label: translate(locale, 'mobile.punctuation.smart'),
      description: translate(locale, 'mobile.punctuation.smart_hint'),
    },
    {
      value: 'omitFinalPeriod',
      label: translate(locale, 'mobile.punctuation.omit_final_period'),
      description: translate(locale, 'mobile.punctuation.omit_final_period_hint'),
    },
    {
      value: 'full',
      label: translate(locale, 'mobile.punctuation.full'),
      description: translate(locale, 'mobile.punctuation.full_hint'),
    },
  ] as const;
  const punctuation =
    punctuationOptions.find((option) => option.value === preferences.punctuationStyle) ??
    punctuationOptions[0];

  if (page === 'keyboards') return <KeyboardsScreen onBack={() => setPage('root')} />;
  if (page === 'translation') return <TranslationLanguagesScreen onBack={() => setPage('root')} />;

  return (
    <Screen header={<PageHeader onBack={onBack} title="设置" />}>
      {/* Partition and desktop settings have the same name and order: Keyboard → Language (Interface, Common Narratives, Translation Target) → Privacy; Only items that have been applied on mobile devices are displayed. */}
      <SectionHeader first title="mobile.settings.keyboard_group" />
      <Card>
        <Row
          icon="keyboard"
          description="增删与排序切换条上的键盘"
          onPress={() => setPage('keyboards')}
          title="Pressay 键盘"
        />
      </Card>
      <SectionHeader title="mobile.settings.language_group" />
      <Card>
        <Row
          description={
            explicitLocale
              ? INTERFACE_LANGUAGE_NAMES[explicitLocale]
              : translate(locale, 'mobile.language.follow_system', {
                  language: INTERFACE_LANGUAGE_NAMES[systemLocale],
                })
          }
          descriptionIsUserContent
          onPress={() => setPicker('interface')}
          icon="globe"
          title="界面语言"
        />
        <Row
          description={
            preferences.spokenLanguages.length === 0
              ? translate(locale, 'mobile.settings.dictation_languages.default', {
                  languages: formatList(
                    locale,
                    resolveSpokenLanguages([]).map((code) => localizedLanguageName(locale, code)),
                  ),
                })
              : formatList(
                  locale,
                  preferences.spokenLanguages.map((code) => localizedLanguageName(locale, code)),
                )
          }
          descriptionIsUserContent
          onPress={() => setPicker('spoken')}
          icon="mic"
          title="mobile.settings.dictation_languages"
        />
        <Row
          icon="text"
          title="mobile.punctuation.title"
          description={punctuation.label}
          onPress={() => setPicker('punctuation')}
        />
        <Row
          description={
            preferences.translationLanguages.length === 0
              ? translate(locale, 'mobile.translation.choose')
              : formatList(
                  locale,
                  preferences.translationLanguages.map((code) =>
                    localizedLanguageName(locale, code),
                  ),
                )
          }
          descriptionIsUserContent
          onPress={() => setPage('translation')}
          icon="quill"
          title="mobile.translation.title"
        />
      </Card>

      <PrivacySection onOpenHistory={onOpenHistory} />

      <Sheet
        description="选择用户界面中使用的语言。"
        onClose={() => setPicker(null)}
        size="content"
        title="界面语言"
        visible={picker === 'interface'}
      >
        <RadioList
          onChange={(code) => {
            // Follow system: Only the local device is cleared, the account language is retained explicitly, and the interface reverts to the account language (L3).
            void setDisplayLocale(code === FOLLOW_SYSTEM ? null : code);
            setPicker(null);
          }}
          options={[
            {
              value: FOLLOW_SYSTEM,
              label: translate(locale, 'mobile.language.follow_system', {
                language: INTERFACE_LANGUAGE_NAMES[systemLocale],
              }),
            },
            ...INTERFACE_LOCALES.map((code) => ({
              value: code,
              label: INTERFACE_LANGUAGE_NAMES[code],
            })),
          ]}
          value={explicitLocale ?? FOLLOW_SYSTEM}
        />
      </Sheet>

      <Sheet
        description="mobile.punctuation.scope"
        onClose={() => setPicker(null)}
        size="content"
        title="mobile.punctuation.title"
        visible={picker === 'punctuation'}
      >
        <RadioList
          value={punctuation.value}
          options={punctuationOptions}
          onChange={(punctuationStyle) => {
            savePreference({ punctuationStyle });
            setPicker(null);
          }}
        />
      </Sheet>

      <Sheet
        description="mobile.language.picker_description"
        onClose={() => {
          setPicker(null);
          setQuery('');
        }}
        title="mobile.settings.dictation_languages"
        visible={picker === 'spoken'}
      >
        {picker === 'spoken' ? (
          <>
            <Field onChangeText={setQuery} placeholder="搜索语言" value={query} />
            <Text localize={false} style={styles.limit}>
              {translate(locale, '最多选择 {max} 种 · 当前 {count}/{max}', {
                count: preferences.spokenLanguages.length,
                max: MAX_SPOKEN_LANGUAGES,
              })}
            </Text>
            <CheckList
              onToggle={toggleSpokenLanguage}
              options={languages.map((language) => {
                const displayName = localizedLanguageName(locale, language.code);
                const secondary = locale === 'en-US' ? language.native : language.english;
                return {
                  key: language.code,
                  label: displayName,
                  description: secondary !== displayName ? secondary : undefined,
                  checked: preferences.spokenLanguages.includes(language.code),
                };
              })}
            />
          </>
        ) : null}
      </Sheet>
    </Screen>
  );
}

/**
 * The partition header is the name of a plain text group in the official list grouping: 14-point light-colored regular font, without icons.
 * The first partition is close to the page header, and the rest are 24 units away from the previous group.
 */
function SectionHeader({
  title,
  first = false,
}: {
  title: string;
  first?: boolean;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <Text
      accessibilityRole="header"
      style={[styles.sectionTitle, first && styles.sectionTitleFirst]}
    >
      {title}
    </Text>
  );
}

export function LiveSpeechSection(): React.JSX.Element {
  const { state } = useApp();
  const savePreference = useSavePreference();
  const accessToken = state.auth?.session.accessToken;
  const preferred = selectPreferences(state).speechProvider;
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const [attempt, setAttempt] = useState(0);
  const [directory, setDirectory] = useState<{
    token: string;
    providers: GetSpeechProvidersResponse['providers'];
  } | null>(null);
  const providers = directory?.token === accessToken ? directory?.providers : undefined;
  const locale = useLocale();
  const providerLabel = (id: string) =>
    translate(
      locale,
      id === 'soniox' ? 'mobile.settings.speech.soniox' : 'mobile.settings.speech.bailian',
    );
  const [pickerOpen, setPickerOpen] = useState(false);
  const selected = providers?.find((provider) => provider.id === preferred) ?? providers?.[0];
  // Only retrieve the latest ruling for failed receipts, without allowing changes to its reference to re-pull the directory.
  const { adjudicateSessionError } = useApp();
  const adjudicate = useRef(adjudicateSessionError);
  adjudicate.current = adjudicateSessionError;

  useEffect(() => {
    if (!accessToken) return undefined;
    let mounted = true;
    void getSpeechProviders(accessToken)
      .then(({ providers }) => {
        if (mounted)
          setDirectory({
            token: accessToken,
            providers: providers.filter((provider) => MOBILE_SUPPORTED.has(provider.id)),
          });
      })
      .catch((error: unknown) => {
        // 401 Handed over to session arbitration: Logout is only cleared when the request is still from the current session; 401 for old sessions that arrived late.
        // 403. Both network disconnection and service exceptions retain the current session, only indicating that the directory is unavailable. Late acknowledgments after uninstallation are also handled according to the credentials.
        adjudicate.current(error, accessToken);
        if (mounted) setDirectory({ token: accessToken, providers: [] });
      });
    return () => {
      mounted = false;
    };
  }, [accessToken, attempt]);

  return (
    <View style={styles.disclosure}>
      <Text accessibilityRole="header" style={styles.disclosureTitle}>
        mobile.settings.privacy.live
      </Text>
      <Text style={styles.caption}>mobile.settings.privacy.live_intro</Text>
      {selected && providers && providers.length > 1 ? (
        <>
          <Card>
            <Row
              icon="mic"
              title="mobile.settings.speech.priority"
              description={providerLabel(selected.id)}
              descriptionIsUserContent
              onPress={() => setPickerOpen(true)}
            />
          </Card>
          <Sheet
            description="mobile.settings.speech.fallback"
            title="mobile.settings.speech.priority"
            visible={pickerOpen}
            onClose={() => setPickerOpen(false)}
            size="content"
          >
            <RadioList
              value={selected.id}
              options={providers.map((provider) => ({
                value: provider.id,
                label: providerLabel(provider.id),
              }))}
              onChange={(value) => {
                savePreference({ speechProvider: value });
                setPickerOpen(false);
              }}
            />
          </Sheet>
        </>
      ) : null}
      {!providers && accessToken ? (
        <Text style={styles.caption}>mobile.settings.privacy.loading</Text>
      ) : null}
      {providers?.length === 0 ? (
        <>
          <Text style={styles.caption}>mobile.settings.privacy.unavailable</Text>
          <Button
            label="mobile.history.retry"
            size="sm"
            variant="tertiary"
            onPress={() => {
              setDirectory(null);
              setAttempt((value) => value + 1);
            }}
          />
        </>
      ) : null}
      {providers?.map((provider) => (
        <ProviderCard
          key={provider.id}
          name={providerLabel(provider.id)}
          url={provider.privacyPolicyUrl}
          description={
            provider.id === 'soniox'
              ? 'mobile.settings.privacy.soniox'
              : 'mobile.settings.privacy.other'
          }
        />
      ))}
    </View>
  );
}

function PrivacySection({ onOpenHistory }: { onOpenHistory(): void }): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <>
      <SectionHeader title="mobile.settings.section.privacy" />
      <View style={styles.privacy}>
        <Text style={styles.caption}>mobile.settings.privacy.overview</Text>
        <LiveSpeechSection />
        <View style={styles.disclosure}>
          <Text accessibilityRole="header" style={styles.disclosureTitle}>
            mobile.settings.privacy.file
          </Text>
          <Text style={styles.caption}>mobile.settings.privacy.file_intro</Text>
          <ProviderCard
            name="ElevenLabs"
            url="https://elevenlabs.io/privacy-policy"
            description="mobile.settings.privacy.elevenlabs"
          />
        </View>
        <Separator />
        <View style={styles.disclosure}>
          <Text accessibilityRole="header" style={styles.disclosureTitle}>
            mobile.settings.privacy.local
          </Text>
          <Text style={styles.caption}>mobile.settings.privacy.local_body</Text>
          <TextLink
            label="mobile.settings.privacy.history"
            size="sm"
            onPress={onOpenHistory}
            style={styles.historyLink}
          />
        </View>
      </View>
    </>
  );
}

function ProviderCard({
  name,
  url,
  description,
}: {
  name: string;
  url: string;
  description: string;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <Card style={styles.provider}>
      <View style={styles.providerHeader}>
        <Text localize={false} style={styles.disclosureTitle}>
          {name}
        </Text>
        <TextLink label="隐私政策" size="sm" onPress={() => void mobileRuntime.openUrl(url)} />
      </View>
      <Text style={styles.caption}>{description}</Text>
    </Card>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    sectionTitle: {
      fontSize: 14,
      lineHeight: 20,
      color: theme.muted,
      marginTop: 24,
      marginBottom: 8,
      marginLeft: 8,
    },
    sectionTitleFirst: { marginTop: 8 },
    privacy: { gap: 18 },
    caption: { fontSize: 14, lineHeight: 20, color: theme.muted },
    disclosure: { gap: 10 },
    disclosureTitle: { fontSize: 15, fontWeight: '600', color: theme.foreground },
    historyLink: { alignSelf: 'flex-start' },
    provider: { padding: 16, gap: 6 },
    providerHeader: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'space-between',
      alignItems: 'center',
      gap: 8,
    },
    limit: { fontSize: 12, color: theme.muted, marginVertical: 12 },
  });
