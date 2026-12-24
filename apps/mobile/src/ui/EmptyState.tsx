import React from 'react';
import { StyleSheet, View } from 'react-native';
import { Icon } from './Icon';
import { Text } from './i18n';
import { useTheme } from './theme';

export function EmptyState({
  icon,
  title,
  description,
  children,
}: {
  icon: 'history' | 'dictionary' | 'search';
  title: string;
  description: string;
  children?: React.ReactNode;
}): React.JSX.Element {
  const theme = useTheme();
  return (
    <View style={styles.container}>
      <View style={[styles.badge, { backgroundColor: theme.surface }]}>
        <Icon name={icon} size={27} color={theme.foreground} />
      </View>
      <Text accessibilityRole="header" style={[styles.title, { color: theme.foreground }]}>
        {title}
      </Text>
      <Text style={[styles.body, { color: theme.muted }]}>{description}</Text>
      {children}
    </View>
  );
}
const styles = StyleSheet.create({
  container: {
    flexGrow: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingTop: 32,
    paddingBottom: 80,
    paddingHorizontal: 12,
    gap: 8,
  },
  badge: {
    height: 56,
    width: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: 8,
  },
  title: { fontSize: 18, lineHeight: 25, fontWeight: '600', textAlign: 'center' },
  body: { maxWidth: 280, fontSize: 15, lineHeight: 22, textAlign: 'center' },
});
