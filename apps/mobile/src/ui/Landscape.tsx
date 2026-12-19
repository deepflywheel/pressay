import React from 'react';
import { Image, StyleSheet, useColorScheme, View } from 'react-native';

import footer from '../assets/ridge-footer.png';
import hero from '../assets/ridge-hero.png';
import shore from '../assets/shore-card.png';

const images = { footer, hero, shore };

/** Transparent edges blend into the surrounding page or card, even when the appearance changes. */
export function Landscape({
  scene,
  height,
  subtle = false,
}: {
  scene: keyof typeof images;
  height?: number;
  subtle?: boolean;
}) {
  const dark = useColorScheme() === 'dark';
  const opacity = subtle ? (dark ? 0.23 : 0.38) : dark ? 0.42 : 0.72;
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      pointerEvents="none"
      style={height ? [styles.bottom, { height }] : StyleSheet.absoluteFill}
    >
      <Image
        accessible={false}
        source={images[scene]}
        resizeMode="stretch"
        style={[styles.image, { opacity }]}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  bottom: { position: 'absolute', bottom: 0, left: 0, right: 0 },
  image: { width: '100%', height: '100%' },
});
