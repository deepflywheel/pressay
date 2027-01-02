import React, { useMemo, useState } from 'react';
import { StyleSheet } from 'react-native';

import { useApp } from '../../AppProvider';
import { selectPreferences } from '../../../domain/mobile-state';
import { translationLanguagesPatch } from '../../../domain/translation-languages';
import { clientActionOf, userFacingErrorKey } from '../../../services/api-error';
import { showAlert } from '../../../ui/AlertDialog';
import { Text, translate, useLocale } from '../../../ui/i18n';
import { PageHeader, Screen } from '../../../ui/primitives';
import { useTheme, type Theme } from '../../../ui/theme';
import { TranslationLanguagesEditor } from '../../../ui/TranslationLanguagesEditor';

/**
 * Translation Language Page: Addition, deletion, and reordering of common translation targets for accounts.
 * Make local changes first and synchronize with the cloud; the keyboard reads from the same account preference cache, and the next time you press the voice key, it will take effect.
 */
export function TranslationLanguagesScreen({ onBack }: { onBack(): void }): React.JSX.Element {
  const { state, updatePreferences } = useApp();
  const locale = useLocale();
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const preferences = selectPreferences(state);
  const [dragging, setDragging] = useState(false);

  const save = (next: string[]) => {
    updatePreferences(translationLanguagesPatch(next, preferences.lastTranslationLanguage)).catch(
      (error) => {
        // Network and session issues will be left for a future patch; no disturbance will be caused. Only a prompt will appear if the server explicitly refuses (local rollback has been performed according to the receipt).
        const action = clientActionOf(error);
        if (action === 'retry_later' || action === null || action === 'reauth') return;
        showAlert(
          translate(locale, '设置未保存'),
          translate(locale, userFacingErrorKey(error, '请稍后重试')),
        );
      },
    );
  };

  return (
    <Screen
      header={<PageHeader onBack={onBack} title="mobile.translation.title" />}
      scrollEnabled={!dragging}
    >
      <TranslationLanguagesEditor
        languages={preferences.translationLanguages}
        onChange={save}
        onDraggingChange={setDragging}
      />
      {/* The usage instructions were originally placed under the settings page. After the settings page was combined into an official list group, they were moved to this page. */}
      <Text style={styles.caption}>mobile.translation.settings_caption</Text>
      <Text style={styles.caption}>mobile.translation.caption</Text>
    </Screen>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    caption: { fontSize: 14, lineHeight: 20, color: theme.muted, marginLeft: 8, marginTop: 8 },
  });
