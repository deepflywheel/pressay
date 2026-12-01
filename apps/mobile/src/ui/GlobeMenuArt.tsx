import React, { useState } from 'react';
import { StyleSheet, View, type LayoutChangeEvent } from 'react-native';

import { Icon } from './Icon';
import { Text, translate, useLocale } from './i18n';
import { darkTheme, useTheme, withAlpha } from './theme';

/**
 * Schematic diagram of iOS keyboard toggle page: The Earth key menu pops up at the lower part of the keyboard, with Pressay selected.
 * The menus' system text is drawn according to the interface language, following the system's depth as defined by the HeroUI semantic colors.
 * The coordinates are 345 × 186 on the canvas, and the entire image is proportionally scaled to the container's width.
 */
const WIDTH = 345;
const HEIGHT = 186;
const GAP = 6;
const KEY = (WIDTH - 2 * GAP - 9 * GAP) / 10;
const ROW_HEIGHT = 40;
const MENU = { left: 12, top: 12, width: 172, row: 38 };

export function GlobeMenuArt(): React.JSX.Element {
  const locale = useLocale();
  const theme = useTheme();
  const dark = theme === darkTheme;
  const fg = theme.foreground;
  const colors = {
    board: withAlpha(fg, dark ? 0.12 : 0.16),
    key: dark ? withAlpha(fg, 0.3) : withAlpha(theme.surface, 0.85),
    special: withAlpha(fg, dark ? 0.18 : 0.1),
    chip: withAlpha(fg, dark ? 0.22 : 0.12),
  };
  const [scale, setScale] = useState(1);
  const onLayout = (event: LayoutChangeEvent) => setScale(event.nativeEvent.layout.width / WIDTH);
  const keyAt = (left: number, top: number, width: number, color: string) => (
    <View
      key={`${left}:${top}`}
      style={[styles.key, { left, top, width, backgroundColor: color }]}
    />
  );
  const lastLetter = GAP + 7 * (KEY + GAP) + KEY;
  const rows = [
    // The menu covers the middle section of the keyboard.
    ...Array.from({ length: 10 }, (_, index) =>
      keyAt(GAP + index * (KEY + GAP), -12, KEY, colors.key),
    ),
    ...Array.from({ length: 8 }, (_, index) =>
      keyAt(GAP + index * (KEY + GAP), 34, KEY, colors.key),
    ),
    keyAt(lastLetter + GAP, 34, WIDTH - GAP - (lastLetter + GAP), colors.special),
    keyAt(GAP, 80, 62, colors.special),
    keyAt(GAP + 62 + GAP, 80, 166, colors.key),
    keyAt(
      GAP + 62 + GAP + 166 + GAP,
      80,
      WIDTH - GAP - (GAP + 62 + GAP + 166 + GAP),
      colors.special,
    ),
  ];
  const items = [
    { label: translate(locale, '键盘设置…'), selected: false },
    { label: 'English (US)', selected: false },
    { label: 'Pressay', selected: true },
  ];

  return (
    <View
      accessibilityLabel={translate(locale, '按住键盘上的地球键，在弹出的菜单里选 Pressay')}
      accessibilityRole="image"
      accessible
      onLayout={onLayout}
      style={[styles.frame, { height: HEIGHT * scale, backgroundColor: colors.board }]}
    >
      <View
        style={[
          styles.canvas,
          { transform: [{ translateY: (HEIGHT * scale - HEIGHT) / 2 }, { scale }] },
        ]}
      >
        {rows}
        <View style={[styles.globe, { backgroundColor: colors.chip }]}>
          <Icon color={fg} name="globe" size={22} />
        </View>
        {/* Projection and rounded corner cutting are done in two layers: On iOS, overflow hidden at the same layer will also cut off the shadow. */}
        <View style={[styles.menu, { shadowColor: theme.floatShadow }]}>
          <View style={[styles.menuClip, { backgroundColor: theme.surface }]}>
            {items.map((item, index) => (
              <View
                key={item.label}
                style={[
                  styles.item,
                  index > 0 &&
                    !item.selected && {
                      borderTopWidth: StyleSheet.hairlineWidth,
                      borderTopColor: theme.border,
                    },
                  item.selected && { backgroundColor: theme.accent },
                ]}
              >
                <Text
                  allowFontScaling={false}
                  localize={false}
                  numberOfLines={1}
                  style={[styles.itemLabel, { color: item.selected ? theme.accentForeground : fg }]}
                >
                  {item.label}
                </Text>
              </View>
            ))}
          </View>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  frame: {
    width: '100%',
    maxWidth: 420,
    alignSelf: 'center',
    borderRadius: 16,
    overflow: 'hidden',
  },
  canvas: {
    position: 'absolute',
    left: '50%',
    top: 0,
    width: WIDTH,
    height: HEIGHT,
    marginLeft: -WIDTH / 2,
  },
  key: { position: 'absolute', height: ROW_HEIGHT, borderRadius: 6 },
  globe: {
    position: 'absolute',
    left: 12,
    top: 133,
    width: 38,
    height: 38,
    borderRadius: 19,
    alignItems: 'center',
    justifyContent: 'center',
  },
  menu: {
    position: 'absolute',
    left: MENU.left,
    top: MENU.top,
    width: MENU.width,
    borderRadius: 14,
    shadowOpacity: 0.25,
    shadowRadius: 10,
    shadowOffset: { width: 0, height: 4 },
    elevation: 6,
  },
  menuClip: { borderRadius: 14, overflow: 'hidden' },
  item: { height: MENU.row, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
  itemLabel: { fontSize: 16, lineHeight: 20 },
});
