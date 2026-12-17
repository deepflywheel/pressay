import React from 'react';
import { StyleSheet, View } from 'react-native';
import {
  REWRITE_CANCEL_FONT,
  REWRITE_CANCEL_LABEL_GAP,
  REWRITE_CANCEL_LINE,
  REWRITE_LABEL_FONT,
  REWRITE_LABEL_LINE,
  REWRITE_RING_WIDTH,
  REWRITE_TITLE_FONT,
  REWRITE_TITLE_LINE,
  rewriteArc,
  rewriteCancelCircle,
} from './geometry';
import { KText } from './KText';
import type { KeyboardStrings } from './strings.localized';
import type { KeyboardPalette } from './theme';

export interface RewritePickerProps {
  /** Block labels, left to right (all text, this paragraph). */
  readonly labels: readonly [string, string];
  /** The top line: what releasing now does. */
  readonly title: string;
  /** The block under the finger; -1 is the cancel zone. */
  readonly selected: number;
  readonly width: number;
  readonly height: number;
  readonly palette: KeyboardPalette;
  readonly strings: KeyboardStrings;
}

/** Width of the box a block label is laid out in before it is turned along the ring. */
const LABEL_BOX = 200;

/**
 * Rewrite range picker, identical to Typeless: it covers the whole keyboard. The title line says what releasing
 * does; the two ranges are segments of one ring bending over the keyboard and running off both edges; below them
 * the cancel zone grows dark while the finger is in it ("Release to cancel") and shrinks light otherwise ("Cancel").
 * The ring is a bordered circle clipped to each half, with a round end at the midline gap (no SVG in the keyboard).
 * It does not accept touch: the finger stays on the "Help me write" key and the root hits the same geometry.
 */
export function RewritePicker({
  labels,
  title,
  selected,
  width,
  height,
  palette,
  strings,
}: RewritePickerProps): React.JSX.Element {
  const arc = rewriteArc(width, height);
  const cancelActive = selected < 0;
  const cancel = rewriteCancelCircle(width, height, cancelActive);
  const ring = {
    left: arc.centerX - arc.outerRadius,
    top: arc.centerY - arc.outerRadius,
    width: arc.outerRadius * 2,
    height: arc.outerRadius * 2,
    borderRadius: arc.outerRadius,
    borderWidth: REWRITE_RING_WIDTH,
  };
  const segment = (index: 0 | 1): React.JSX.Element => {
    const active = selected === index;
    const fill = active ? palette.returnFill : palette.actionKey;
    const clipLeft = index === 0 ? 0 : arc.capRightX;
    const clipWidth = index === 0 ? arc.capLeftX : width - arc.capRightX;
    const capX = index === 0 ? arc.capLeftX : arc.capRightX;
    const place = arc.labels[index];
    return (
      <React.Fragment key={index}>
        <View style={[styles.clip, { left: clipLeft, width: clipWidth, height }]}>
          <View style={[styles.ring, ring, { left: ring.left - clipLeft, borderColor: fill }]} />
        </View>
        {/* Only the half of the round end that sticks out into the gap: the unselected fill is translucent, and
            overlapping the ring would darken the other half. */}
        <View
          style={[
            styles.capClip,
            {
              left: index === 0 ? capX : capX - REWRITE_RING_WIDTH / 2,
              top: arc.capY - REWRITE_RING_WIDTH / 2,
            },
          ]}
        >
          <View
            style={[
              styles.cap,
              { left: index === 0 ? -REWRITE_RING_WIDTH / 2 : 0, backgroundColor: fill },
            ]}
          />
        </View>
        <View
          accessibilityRole="button"
          accessibilityState={{ selected: active }}
          style={[
            styles.label,
            {
              left: place.x - LABEL_BOX / 2,
              top: place.y - REWRITE_LABEL_LINE / 2,
              transform: [{ rotate: `${place.rotateDeg}deg` }],
            },
          ]}
        >
          <KText
            numberOfLines={1}
            adjustsFontSizeToFit
            minimumFontScale={0.75}
            style={[
              styles.labelText,
              {
                fontWeight: active ? '600' : '400',
                color: active ? palette.returnInk : palette.foreground,
              },
            ]}
          >
            {labels[index]}
          </KText>
        </View>
      </React.Fragment>
    );
  };
  return (
    <View
      pointerEvents="none"
      accessibilityViewIsModal
      style={[styles.root, { width, height, backgroundColor: palette.panel }]}
    >
      <View
        style={[
          styles.cancel,
          {
            left: cancel.left,
            top: cancel.top,
            width: cancel.radius * 2,
            height: cancel.radius * 2,
            borderRadius: cancel.radius,
            backgroundColor: cancelActive ? palette.actionKeyPressed : palette.actionKey,
          },
        ]}
      >
        <KText
          numberOfLines={1}
          style={[
            styles.cancelText,
            {
              color: palette.foreground,
              marginTop: REWRITE_CANCEL_LABEL_GAP - REWRITE_CANCEL_LINE / 2,
            },
          ]}
        >
          {cancelActive ? strings.releaseToCancel : strings.cancel}
        </KText>
      </View>
      {segment(0)}
      {segment(1)}
      <View style={[styles.title, { top: arc.titleCenterY - REWRITE_TITLE_LINE / 2, width }]}>
        <KText
          numberOfLines={1}
          style={[styles.titleText, { fontWeight: '600', color: palette.foreground }]}
        >
          {title}
        </KText>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { position: 'absolute', left: 0, top: 0, overflow: 'hidden' },
  clip: { position: 'absolute', top: 0, overflow: 'hidden' },
  ring: { position: 'absolute', backgroundColor: 'transparent' },
  capClip: {
    position: 'absolute',
    width: REWRITE_RING_WIDTH / 2,
    height: REWRITE_RING_WIDTH,
    overflow: 'hidden',
  },
  cap: {
    position: 'absolute',
    top: 0,
    width: REWRITE_RING_WIDTH,
    height: REWRITE_RING_WIDTH,
    borderRadius: REWRITE_RING_WIDTH / 2,
  },
  label: {
    position: 'absolute',
    width: LABEL_BOX,
    height: REWRITE_LABEL_LINE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  labelText: { fontSize: REWRITE_LABEL_FONT, lineHeight: REWRITE_LABEL_LINE, textAlign: 'center' },
  cancel: { position: 'absolute', alignItems: 'center' },
  cancelText: { fontSize: REWRITE_CANCEL_FONT, lineHeight: REWRITE_CANCEL_LINE },
  title: {
    position: 'absolute',
    left: 0,
    height: REWRITE_TITLE_LINE,
    alignItems: 'center',
    justifyContent: 'center',
  },
  titleText: { fontSize: REWRITE_TITLE_FONT, lineHeight: REWRITE_TITLE_LINE },
});
