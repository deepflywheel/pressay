import React, { useEffect, useMemo, useRef, useState } from 'react';
import { StyleSheet, View, type GestureResponderEvent } from 'react-native';
import { FONT_CHARACTER, FONT_MODIFIER, FONT_SPACE_LABEL, KEY_RADIUS } from './geometry';
import { Icon } from './Icon';
import { KeyTouches } from './key-touches';
import { KText } from './KText';
import {
  lettersKeyFor,
  placeKeys,
  rowsFor,
  type KeyLayer,
  type PlacedKey,
  type TypingKeyboard,
} from './layouts';
import type { ReturnKeyType } from './model';
import {
  CALLOUT_FONT,
  VARIANT_ITEM_WIDTH,
  calloutFrame,
  variantIndexAt,
  variantStrip,
} from './popups';
import { caseFor, keyboardLocale, type ShiftState } from './shift';
import type { KeyboardStrings } from './strings.localized';
import type { KeyboardPalette } from './theme';

export interface TypingFaceProps {
  /** Current typing surface: The key surface retrieves data based on the directory ID. Pinyin is processed using the own key surface according to the layout. */
  readonly keyboard: TypingKeyboard;
  readonly layer: KeyLayer;
  readonly shift: ShiftState;
  readonly returnKey: ReturnKeyType;
  readonly width: number;
  readonly height: number;
  readonly palette: KeyboardPalette;
  readonly strings: KeyboardStrings;
  /** Incremental when the surface is replaced (host session, keyboard, or layer change): All in-progress touches are invalidated. */
  readonly resetToken: string;
  canSwipe(): boolean;
  onPress(): void;
  onTap(key: PlacedKey): void;
  onBackspaceRepeat(): void;
  onVariant(value: string): void;
  onSwipe(direction: -1 | 1): void;
}

interface Variants {
  readonly key: PlacedKey;
  readonly index: number;
}

/**
 * Typing surface: The keycaps are arranged according to the measured width, height, and weight. Touch is uniformly received by a transparent overlay on the surface.
 * In JS, determine by hit area—the same for both ends, without relying on individual button controls.
 */
export function TypingFace(props: TypingFaceProps): React.JSX.Element {
  const { keyboard, layer, width, height, palette, strings } = props;
  const locale = keyboardLocale(keyboard.id);
  // Shift only applies to the letter layer; keys for the number and symbol layers remain unchanged.
  const shift: ShiftState = layer === 'alpha' ? props.shift : 'off';
  const { id, layout } = keyboard;
  const keys = useMemo(
    () => placeKeys(rowsFor(layer, { id, layout }), width, height),
    [layer, id, layout, width, height],
  );
  const [pressed, setPressed] = useState<ReadonlyMap<number, PlacedKey>>(new Map());
  const [variants, setVariants] = useState<Variants | null>(null);
  const latest = useRef(props);
  latest.current = props;
  const keysRef = useRef(keys);
  keysRef.current = keys;

  const touches = useMemo(
    () =>
      new KeyTouches(
        () => keysRef.current,
        {
          press: (touchId, key) => {
            setPressed((current) => new Map(current).set(touchId, key));
            latest.current.onPress();
          },
          release: (touchId) =>
            setPressed((current) => {
              if (!current.has(touchId)) return current;
              const next = new Map(current);
              next.delete(touchId);
              return next;
            }),
          tap: (key) => latest.current.onTap(key),
          backspaceRepeat: () => latest.current.onBackspaceRepeat(),
          variants: (_, key, index) => setVariants(key ? { key, index } : null),
          commitVariant: (value) => latest.current.onVariant(value),
          swipe: (direction) => latest.current.onSwipe(direction),
        },
        {
          canSwipe: () => latest.current.canSwipe(),
          variantIndexAt: (key, x) => variantIndexAt(key, x, latest.current.width),
          setTimeout: (callback, ms) => setTimeout(callback, ms),
          clearTimeout: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
        },
      ),
    [],
  );

  // Replaced or uninstalled: Eliminate in-transit touches and timers, preventing endless deletion.
  useEffect(() => {
    touches.reset();
    setPressed(new Map());
    setVariants(null);
  }, [touches, props.resetToken, keys]);
  useEffect(() => () => touches.reset(), [touches]);

  const forEachChanged = (
    event: GestureResponderEvent,
    handle: (id: number, x: number, y: number, t: number) => void,
  ): void => {
    const { changedTouches, timestamp } = event.nativeEvent;
    for (const touch of changedTouches)
      handle(
        Number(touch.identifier),
        touch.locationX,
        touch.locationY,
        touch.timestamp ?? timestamp,
      );
  };

  const pressedKeys = new Set(pressed.values());
  const callout = [...pressed.values()].find(
    (key) => key.spec.kind === 'character' && variants?.key !== key,
  );

  return (
    <View style={{ width, height }}>
      {keys.map((key) => (
        <KeyCap
          key={`${key.row}:${key.frame.x}`}
          placed={key}
          pressed={pressedKeys.has(key)}
          shift={shift}
          keyboard={keyboard}
          locale={locale}
          returnKey={props.returnKey}
          palette={palette}
          strings={strings}
        />
      ))}
      {callout ? (
        <Callout placed={callout} shift={shift} locale={locale} width={width} palette={palette} />
      ) : null}
      {variants ? (
        <VariantStrip
          variants={variants}
          shift={shift}
          locale={locale}
          width={width}
          palette={palette}
        />
      ) : null}
      <View
        style={StyleSheet.absoluteFill}
        onTouchStart={(event) => forEachChanged(event, (id, x, y, t) => touches.start(id, x, y, t))}
        onTouchMove={(event) => forEachChanged(event, (id, x, y, t) => touches.move(id, x, y, t))}
        onTouchEnd={(event) => forEachChanged(event, (id, x, _, t) => touches.end(id, x, t))}
        onTouchCancel={(event) => forEachChanged(event, (id) => touches.cancel(id))}
      />
    </View>
  );
}

function label(
  placed: PlacedKey,
  shift: ShiftState,
  keyboard: TypingKeyboard,
  locale: string,
  strings: KeyboardStrings,
  returnKey: ReturnKeyType,
): string {
  const { spec } = placed;
  switch (spec.kind) {
    case 'character':
      return caseFor(spec.value ?? '', shift, locale);
    case 'switchView':
      // The key names on the back letter layer follow the keyboard layout (ABC, АБВ); the pinyin-based interface copy is used for the interface text.
      if (spec.target === 'alpha')
        return lettersKeyFor(keyboard) ?? strings.lettersKey['pinyin-qwerty'];
      return spec.target === 'symbol' ? strings.symbolKey : strings.numericKey;
    case 'return':
      return strings.returnKey[returnKey];
    case 'space':
      return strings.space;
    default:
      return '';
  }
}

function KeyCap({
  placed,
  pressed,
  shift,
  keyboard,
  locale,
  returnKey,
  palette,
  strings,
}: {
  placed: PlacedKey;
  pressed: boolean;
  shift: ShiftState;
  keyboard: TypingKeyboard;
  locale: string;
  returnKey: ReturnKeyType;
  palette: KeyboardPalette;
  strings: KeyboardStrings;
}): React.JSX.Element {
  const { spec, frame } = placed;
  const prominent = spec.kind === 'return';
  const fill = prominent ? palette.returnFill : pressed ? palette.keyPressed : palette.key;
  const ink = prominent ? palette.returnInk : palette.foreground;
  let content: React.JSX.Element | null = null;
  if (spec.kind === 'shift') {
    const icon = shift === 'locked' ? 'capslock' : shift === 'shifted' ? 'shift-filled' : 'shift';
    content = <Icon name={icon} color={ink} size={24} />;
  } else if (spec.kind === 'backspace') {
    content = <Icon name="backspace" color={ink} size={24} />;
  } else {
    const text = label(placed, shift, keyboard, locale, strings, returnKey);
    const fontSize =
      spec.kind === 'character'
        ? FONT_CHARACTER
        : spec.kind === 'space'
          ? FONT_SPACE_LABEL
          : FONT_MODIFIER;
    content = (
      // No need to use adjustsFontSizeToFit: On Android, it minimizes text in a fixed-width container; the font size remains geometric.
      <KText
        numberOfLines={1}
        style={[
          styles.label,
          { fontSize, color: ink },
          spec.kind === 'space' ? styles.spaceLabel : null,
        ]}
      >
        {text}
      </KText>
    );
  }
  return (
    <View
      pointerEvents="none"
      accessibilityLabel={
        spec.kind === 'shift'
          ? strings.shift
          : spec.kind === 'backspace'
            ? strings.backspace
            : undefined
      }
      style={[
        styles.key,
        {
          left: frame.x,
          top: frame.y,
          width: frame.width,
          height: frame.height,
          backgroundColor: fill,
        },
      ]}
    >
      {content}
    </View>
  );
}

function Callout({
  placed,
  shift,
  locale,
  width,
  palette,
}: {
  placed: PlacedKey;
  shift: ShiftState;
  locale: string;
  width: number;
  palette: KeyboardPalette;
}): React.JSX.Element {
  const frame = calloutFrame(placed, width);
  const text = caseFor(placed.spec.value ?? '', shift, locale);
  return (
    <View
      pointerEvents="none"
      style={[
        styles.popup,
        {
          left: frame.x,
          top: frame.y,
          width: frame.width,
          height: frame.height,
          backgroundColor: palette.key,
          shadowColor: palette.floatShadow,
        },
      ]}
    >
      <KText style={[styles.calloutText, { color: palette.foreground }]}>{text}</KText>
    </View>
  );
}

function VariantStrip({
  variants,
  shift,
  locale,
  width,
  palette,
}: {
  variants: Variants;
  shift: ShiftState;
  locale: string;
  width: number;
  palette: KeyboardPalette;
}): React.JSX.Element {
  const values = variants.key.spec.variants ?? [];
  const frame = variantStrip(variants.key, values.length, width);
  return (
    <View
      pointerEvents="none"
      style={[
        styles.popup,
        styles.variantRow,
        {
          left: frame.x,
          top: frame.y,
          width: frame.width,
          height: frame.height,
          backgroundColor: palette.key,
          shadowColor: palette.floatShadow,
        },
      ]}
    >
      {values.map((value, index) => (
        <View
          key={value}
          style={[
            styles.variant,
            index === variants.index ? { backgroundColor: palette.returnFill } : null,
          ]}
        >
          <KText
            style={[
              styles.variantText,
              { color: index === variants.index ? palette.returnInk : palette.foreground },
            ]}
          >
            {caseFor(value, shift, locale)}
          </KText>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  key: {
    position: 'absolute',
    borderRadius: KEY_RADIUS,
    alignItems: 'center',
    justifyContent: 'center',
  },
  // Fill the key width and then center: In the systems fonts of manufacturers like Samsung, the measured font width of RN is relatively small. Without leaving any margin, the last character may be cut off.
  label: { width: '100%', fontWeight: '400', textAlign: 'center', paddingHorizontal: 4 },
  spaceLabel: { opacity: 0.4 },
  popup: {
    position: 'absolute',
    borderRadius: KEY_RADIUS,
    alignItems: 'center',
    justifyContent: 'center',
    // Preview and long-press menu shadows (equivalent to Typeless); the keycaps themselves have no shadows.
    shadowOpacity: 0.1,
    shadowRadius: 8,
    shadowOffset: { width: 0, height: 12 },
    elevation: 6,
  },
  calloutText: { fontSize: CALLOUT_FONT, fontWeight: '400' },
  variantRow: { flexDirection: 'row', paddingVertical: 4 },
  variant: {
    width: VARIANT_ITEM_WIDTH,
    alignSelf: 'stretch',
    borderRadius: 6,
    alignItems: 'center',
    justifyContent: 'center',
  },
  variantText: { fontSize: 22 },
});
