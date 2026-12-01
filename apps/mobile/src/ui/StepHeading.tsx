import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { Typography } from 'heroui-native';

import { Text, translate, useLocale } from './i18n';
import { Heading } from './primitives';
import { useTheme, type Theme } from './theme';

/**
 * Header of the Boot and Permissions Pages: Optional title, bold heading, and a description. The title is an h2 heading for HeroUI `Typography.Heading`.
 * The description is the muted text of `Typography.Paragraph`, with font size and line height set to the HeroUI standard.
 */
export function StepHeading({
  eyebrow,
  title,
  description,
  compact = false,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  compact?: boolean;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const locale = useLocale();
  return (
    <View style={compact ? styles.headingCompact : styles.heading}>
      {eyebrow ? <Text style={styles.eyebrow}>{eyebrow}</Text> : null}
      <Heading align="center">{title}</Heading>
      {description ? (
        <Typography.Paragraph align="center" color="muted" style={styles.description}>
          {translate(locale, description)}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    heading: { marginTop: 20 },
    headingCompact: { marginTop: 0 },
    eyebrow: { fontSize: 14, color: theme.muted, fontWeight: '500', marginBottom: 8 },
    description: { marginTop: 12 },
  });
