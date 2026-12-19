import React from 'react';
import { Image, StyleSheet, View } from 'react-native';

import backspace from '../keyboard/icons/backspace.png';
import shift from '../keyboard/icons/shift.png';
import { keyboardStrings } from '../keyboard/strings.localized';
import { IS_HARMONY } from '../native/platform';
import { Icon } from './Icon';
import { Text, translate, useLocale } from './i18n';
import { GuideFrame } from './permission-guide/parts';
import { useTheme } from './theme';

/** HarmonyOS shows the input method list over the keyboard, anchored above the globe. */
function HarmonyKeyboard(): React.JSX.Element {
  const theme = useTheme();
  const strings = keyboardStrings(useLocale());
  const rows = [
    [...'QWERTYUIOP'],
    [...'ASDFGHJKL'],
    ['shift', ...'ZXCVBNM', 'backspace'],
    [strings.numericKey, strings.space, strings.returnKey.return],
  ];
  return (
    <View style={[styles.keyboard, { backgroundColor: theme.border }]}>
      {rows.map((row, index) => (
        <View key={index} style={[styles.keyRow, index === 1 && styles.insetRow]}>
          {row.map((key) => {
            const modifier = key === 'shift' || key === 'backspace';
            return (
              <View
                key={key}
                style={[
                  styles.key,
                  { backgroundColor: theme.surface },
                  modifier && styles.modifier,
                  key === strings.space && styles.space,
                ]}
              >
                {modifier ? (
                  <Image
                    source={key === 'shift' ? shift : backspace}
                    style={[styles.keyIcon, { tintColor: theme.foreground }]}
                  />
                ) : (
                  <Text
                    allowFontScaling={false}
                    localize={false}
                    style={[styles.keyLabel, { color: theme.foreground }]}
                  >
                    {key}
                  </Text>
                )}
              </View>
            );
          })}
        </View>
      ))}
      <Icon color={theme.foreground} name="globe" size={17} style={styles.harmonyGlobe} />
    </View>
  );
}

/** Show the switcher above its anchor. In the warning state it shares a row with the instructions. */
export function GlobeMenuArt({ compact = false }: { compact?: boolean }): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const label = translate(locale, '按住键盘上的地球键，在弹出的菜单里选 Pressay');
  const items = IS_HARMONY
    ? [translate(locale, '简体中文'), 'Pressay', 'English (US)']
    : [translate(locale, '键盘设置…'), 'English (US)', 'Pressay'];
  const menu = (
    <View
      style={[
        styles.menu,
        IS_HARMONY && styles.harmonyMenu,
        { backgroundColor: theme.overlay, shadowColor: theme.floatShadow },
      ]}
    >
      {items.map((item) => {
        const selected = item === 'Pressay';
        return (
          <View
            key={item}
            style={[
              styles.item,
              compact && styles.compactItem,
              IS_HARMONY && styles.harmonyItem,
              selected && { backgroundColor: theme.accent },
            ]}
          >
            <Text
              allowFontScaling={false}
              localize={false}
              numberOfLines={1}
              style={[
                styles.itemLabel,
                compact && styles.compactLabel,
                IS_HARMONY && styles.harmonyLabel,
                { color: selected ? theme.accentForeground : theme.foreground },
              ]}
            >
              {item}
            </Text>
            {IS_HARMONY && selected && (
              <Icon name="check" size={14} color={theme.accentForeground} />
            )}
          </View>
        );
      })}
    </View>
  );
  if (IS_HARMONY) {
    return (
      <GuideFrame height={256} label={label}>
        <HarmonyKeyboard />
        {menu}
      </GuideFrame>
    );
  }
  return (
    <View
      accessibilityLabel={label}
      accessibilityRole="image"
      accessible
      style={[
        styles.frame,
        compact ? styles.compact : styles.full,
        {
          backgroundColor: theme.default,
          experimental_backgroundImage: `linear-gradient(to bottom, ${theme.background}, ${theme.default})`,
        },
      ]}
    >
      {menu}
      <Icon color={theme.foreground} name="globe" size={compact ? 21 : 26} style={styles.globe} />
    </View>
  );
}

const styles = StyleSheet.create({
  keyboard: {
    position: 'absolute',
    bottom: 0,
    width: '100%',
    paddingTop: 9,
    paddingHorizontal: 5,
    paddingBottom: 21,
    gap: 5,
  },
  keyRow: { flexDirection: 'row', gap: 4 },
  insetRow: { paddingHorizontal: '4%' },
  key: { flex: 1, height: 25, borderRadius: 5, alignItems: 'center', justifyContent: 'center' },
  modifier: { flex: 1.5 },
  space: { flex: 2.6 },
  keyIcon: { width: 15, height: 15 },
  keyLabel: { fontSize: 12, lineHeight: 16 },
  harmonyGlobe: { marginLeft: 17, marginTop: 4 },
  harmonyMenu: { position: 'absolute', bottom: 51, left: 14, width: 153 },
  harmonyItem: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    paddingHorizontal: 10,
    height: 31,
  },
  harmonyLabel: { fontSize: 13, lineHeight: 17 },
  frame: { alignSelf: 'center', borderRadius: 24, overflow: 'hidden' },
  full: {
    width: '100%',
    maxWidth: 396,
    gap: 11,
    paddingTop: 16,
    paddingHorizontal: 11,
    paddingBottom: 19,
  },
  compact: { flex: 1, maxWidth: 182, borderRadius: 16, padding: 7, gap: 6 },
  menu: {
    maxWidth: 202,
    padding: 5,
    borderRadius: 16,
    shadowOpacity: 0.08,
    shadowRadius: 11,
    shadowOffset: { width: 0, height: 8 },
    elevation: 6,
  },
  item: { height: 34, borderRadius: 10, justifyContent: 'center', paddingHorizontal: 13 },
  compactItem: { height: 25, paddingHorizontal: 8 },
  itemLabel: { fontSize: 16, lineHeight: 20 },
  compactLabel: { fontSize: 14, lineHeight: 18 },
  globe: { marginLeft: 9 },
});
