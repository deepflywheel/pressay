import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import { Typography } from 'heroui-native';

import { Text, translate, useLocale } from './i18n';
import { Heading } from './primitives';
import { useTheme, type Theme } from './theme';

/** Shared title and explanation for setup and permission screens. */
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
      <Heading align="start" style={styles.title}>
        {title}
      </Heading>
      {description ? (
        <Typography.Paragraph align="start" color="muted" style={styles.description}>
          {translate(locale, description)}
        </Typography.Paragraph>
      ) : null}
    </View>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    heading: { marginTop: 25 },
    headingCompact: { marginTop: 0 },
    eyebrow: { fontSize: 14, color: theme.muted, fontWeight: '500', marginBottom: 8 },
    title: { fontSize: 28, lineHeight: 36, letterSpacing: -0.7 },
    description: { marginTop: 11, fontSize: 16, lineHeight: 25 },
  });
