import React from 'react';
import { View } from 'react-native';
import { useTheme } from './theme';

export function SoundBars({ scale = 1 }: { scale?: number }): React.JSX.Element {
  const theme = useTheme();
  return (
    <View accessible={false} style={{ flexDirection: 'row', alignItems: 'center', gap: 3 }}>
      {[4, 7, 12, 8, 15, 18, 9, 13, 6, 3].map((height) => (
        <View
          key={height}
          style={{
            height: height * scale,
            width: 3,
            borderRadius: 2,
            backgroundColor: theme.accent,
          }}
        />
      ))}
    </View>
  );
}
