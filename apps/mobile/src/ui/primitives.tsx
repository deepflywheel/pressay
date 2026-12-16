import React, { createContext, useContext, useEffect, useMemo, useRef } from 'react';
import {
  Image,
  SafeAreaView,
  ScrollView,
  StyleSheet,
  useColorScheme,
  type TextInput,
  View,
  type KeyboardTypeOptions,
  type StyleProp,
  type TextStyle,
  type ViewStyle,
} from 'react-native';
import {
  BottomSheet,
  type BottomSheetRef,
  Button as HeroButton,
  Card as HeroCard,
  Checkbox,
  Chip,
  ControlField,
  Description,
  FieldError,
  Input,
  Label,
  LinkButton,
  ListGroup,
  Menu,
  Radio,
  RadioGroup,
  Separator,
  Spinner,
  Surface,
  Tabs,
  Typography,
  useThemeColor,
} from 'heroui-native';

import pressayMark from '../assets/pressay-mark.png';
import pressayWordmarkLogotype from '../assets/pressay-wordmark-logotype.png';
import pressayWordmarkSymbol from '../assets/pressay-wordmark-symbol.png';
import backdropArtwork from '../assets/backdrop.webp';
import backdropDarkArtwork from '../assets/backdrop-dark.webp';
import { IS_HARMONY } from '../native/platform';
import { devlog } from '../services/devlog';
import { Icon, type IconName } from './Icon';
import { KeyboardInsetView, useKeyboardOverlap, useRevealEndOnKeyboard } from './KeyboardInsetView';
import { useTheme, type Theme } from './theme';
import { Text, translate, useLocale } from './i18n';

/**
 * Control layer of the entire app: All controls that have corresponding components in HeroUI Native are directly used as components (in accordance with the product's "design language" and "design framework").
 * Dimension files, field variations, and combination methods follow the official example app.
 * External APIs should be kept as stable as possible, with minimal changes to screen invocation points. There are only three components in HeroUI Native that do not have corresponding components, as indicated in their respective annotations:
 * Page skeleton `Screen`, page header `PageHeader` (the official example uses the Stack page header of Expo Router), and progress bar `Progress`.
 */

/**
 * Is the current control displayed at the bottom panel? The input boxes, radio buttons, and multiple selection options in the panel `secondary`. Radio buttons and multiple selections are no longer nested within cards.
 *. Provided by `Sheet`, does not need to be declared individually at the call site.
 */
const InSheet = createContext(false);

/**
 * `scrollEnabled` Enables horizontal scrolling to lock out vertical scrolling during gestures: Native scrolling on iOS cancels JavaScript gestures as soon as it starts.
 * It can only be turned off from the outside at the moment when it is claimed.
 */
export function Screen({
  children,
  style,
  scrollEnabled = true,
  onScrollBeginDrag,
  backdrop = false,
  fixed = false,
  revealEndOnKeyboard = false,
  floating,
  header,
}: {
  children: React.ReactNode;
  /**
   * Page Header (`PageHeader`): The Stack page header of the official example app is pinned at the top of the page, not scrolling with the content.
   */
  header?: React.ReactNode;
  /**
   * A control that floats above the page and does not scroll with the content (the dictionary's floating add button): Similar to the floating button in the lower right corner of the official example app.
   * Stuck on the screen instead of at the end of scrollable content.
   */
  floating?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  scrollEnabled?: boolean;
  onScrollBeginDrag?: () => void;
  /**
   * Full-screen marketing background: The same pair of code renders from the website are taken one by one according to the theme—light `backdrop.webp`, dark `backdrop-dark.webp`
   *; The colors are replaced as the system switches between light and dark modes, without darkening the light colors to create a dark version.
   */
  backdrop?: boolean;
  /**
   * No scrolling, collapses with keyboard: Content arranged to the visible height, with the main button at the top of the keyboard (same as Typeless for guided practice pages).
   * Android has a window `adjustResize` that shrinks, while iOS has `KeyboardInsetView` that takes up the height occupied by the keyboard (the same applies to the iPad).
   */
  fixed?: boolean;
  /**
   * After the keyboard pops up, scroll to the end of the page: the page below the input box is immediately followed by the submit button (delete account). The system only ensures that the input box is visible.
   * Button will remain behind the keyboard.
   */
  revealEndOnKeyboard?: boolean;
}): React.JSX.Element {
  const theme = useTheme();
  const dark = useColorScheme() === 'dark';
  const styles = useMemo(() => createStyles(theme), [theme]);
  const body = (
    <View style={[styles.screenContent, header ? styles.screenContentBelowHeader : null, style]}>
      {children}
    </View>
  );
  const scrollFrame = useRef<View>(null);
  const scroll = useRef<ScrollView>(null);
  const uncountedOverlap = useKeyboardOverlap(scrollFrame, { missedBySystemOnly: true });
  useRevealEndOnKeyboard(scroll, revealEndOnKeyboard && !fixed);
  return (
    <SafeAreaView style={styles.safe}>
      {/*
       * The image itself is explicitly filled to the outer edge: The release package is drawn at the inherent size of the image (888×444pt) when only the four sides are aligned.
       * The background of the login page is only stretched to half the screen, with a solid border at the bottom.
       */}
      {backdrop ? (
        <View pointerEvents="none" style={StyleSheet.absoluteFill}>
          <Image
            resizeMode="cover"
            source={dark ? backdropDarkArtwork : backdropArtwork}
            style={styles.backdropImage}
          />
        </View>
      ) : null}
      {header}
      {fixed ? (
        <KeyboardInsetView style={styles.fixed}>{body}</KeyboardInsetView>
      ) : (
        <View ref={scrollFrame} style={styles.fixed}>
          <ScrollView
            automaticallyAdjustKeyboardInsets
            // The system's automatic override does not detect occlusion under the iPad "full-screen App", so we need to add the missing section (keyboard-overlap.ts).
            contentInset={uncountedOverlap > 0 ? { bottom: uncountedOverlap } : undefined}
            contentContainerStyle={styles.scroll}
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            onScrollBeginDrag={onScrollBeginDrag}
            ref={scroll}
            scrollEnabled={scrollEnabled}
            scrollIndicatorInsets={uncountedOverlap > 0 ? { bottom: uncountedOverlap } : undefined}
          >
            {body}
          </ScrollView>
        </View>
      )}
      {floating}
    </SafeAreaView>
  );
}

/**
 * Title: HeroUI `Typography.Heading`, with font size, weight, and spacing set to the HeroUI title level (h2 means text-3xl, semibold, tracking-tight);
 * type), with a title role that supports screen reading. The string child nodes have been translated into the interface language; the data is transmitted in the `localize={false}` format.
 */
export function Heading({
  children,
  type = 'h2',
  align,
  localize = true,
  numberOfLines,
  style,
}: {
  children: React.ReactNode;
  type?: 'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6';
  align?: 'start' | 'center' | 'end';
  localize?: boolean;
  numberOfLines?: number;
  style?: StyleProp<TextStyle>;
}): React.JSX.Element {
  const locale = useLocale();
  const content = localize
    ? React.Children.map(children, (child) =>
        typeof child === 'string' ? translate(locale, child) : child,
      )
    : children;
  return (
    <Typography.Heading align={align} numberOfLines={numberOfLines} style={style} type={type}>
      {content}
    </Typography.Heading>
  );
}

/** The brand symbol is placed on the page surface at `accent` (brand/logo/「consumption」). */
export function BrandMark({ size = 46 }: { size?: number }): React.JSX.Element {
  const theme = useTheme();
  return (
    <Image
      accessibilityLabel="Pressay"
      resizeMode="contain"
      source={pressayMark}
      style={{ width: size, height: size, tintColor: theme.accent }}
    />
  );
}

/**
 * For horizontal combined symbols in two colors: use `accent` for the symbols, and `foreground` for the text elements (e.g., use graphics for the word “consumption”).
 * RN does not render SVG. It generates a script to split the wordmark.svg into two PNG files on the same canvas. These files are stacked to form the original combination mark, each with a different tintColor.
 */
export function Wordmark({ height = 28 }: { height?: number }): React.JSX.Element {
  const theme = useTheme();
  const size = { width: (height * 251) / 56, height };
  // Both layers explicitly define the container dimensions: When the release package is centered on the four sides, it is drawn at the native PNG dimensions (251×56pt), with the overflowing part approximately 2 times the size.
  const layer = { position: 'absolute' as const, top: 0, left: 0, ...size };
  return (
    <View accessibilityLabel="Pressay" accessibilityRole="image" accessible style={size}>
      <Image
        resizeMode="contain"
        source={pressayWordmarkSymbol}
        style={[layer, { tintColor: theme.accent }]}
      />
      <Image
        resizeMode="contain"
        source={pressayWordmarkLogotype}
        style={[layer, { tintColor: theme.foreground }]}
      />
    </View>
  );
}

/** The Pro identity of the assigned user is based on the HeroUI accent software; the Free version remains a standard, secondary text. */
export function EntitlementBadge({ pro }: { pro: boolean }): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return pro ? (
    <Chip color="accent" size="sm" style={styles.entitlementPro} variant="soft">
      <Chip.Label>Pro</Chip.Label>
    </Chip>
  ) : (
    <Text localize={false} style={styles.entitlementFree}>
      Free
    </Text>
  );
}

/**
 * HeroUI Button: Each block can have at most one `primary` (emphasized in blue), with secondary actions `secondary` / `tertiary`.
 * Low-frequency actions `ghost`, destructive actions `danger`. The size is based on the default HeroUI Native file `md` (48 pixels high).
 * `lg` Only add buttons to the floating elements; small actions in the header, within rows, and within cards are handled by the calling party to `sm`.
 * Keep the original variant unmarked, only dim the entire variant in the HeroUI disabled state.
 * `loading` follows the official "Disabled State" example: the button is disabled, a `Spinner` with `sm` is placed in front of the label, and the label displays as usual.
 * (Replace the callout with a present continuous phrase), don't replace the entire button with a lonely circle.
 */
export function Button({
  label,
  accessibilityLabel,
  onPress,
  variant = 'primary',
  size,
  disabled = false,
  loading = false,
  icon,
  style,
  className,
}: {
  label: string;
  accessibilityLabel?: string;
  onPress(): void;
  variant?: 'primary' | 'secondary' | 'tertiary' | 'ghost' | 'danger';
  size?: 'sm' | 'md' | 'lg';
  disabled?: boolean;
  loading?: boolean;
  /** Icon in front of the text; three entries on the login homepage are each embedded with an icon. */
  icon?: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  /** HeroUI class name; only used for the official example to adjust the background color in the same position (in the dialog box, `tertiary`, components "dialog box"). */
  className?: string;
}): React.JSX.Element {
  const theme = useTheme();
  const locale = useLocale();
  const text = translate(locale, label);
  // Loop colors match labels: The official example uses accent-foreground for primary, accent for secondary, and other variations follow the label's foreground color.
  const spinnerColor =
    variant === 'primary'
      ? theme.accentForeground
      : variant === 'danger'
        ? theme.dangerForeground
        : variant === 'secondary'
          ? theme.accent
          : theme.foreground;
  return (
    <HeroButton
      accessibilityLabel={accessibilityLabel ? translate(locale, accessibilityLabel) : text}
      className={className}
      isDisabled={disabled || loading}
      onPress={onPress}
      size={size ?? 'md'}
      style={style}
      variant={variant}
    >
      {/* The spinner inside the button is hidden for screen readers: The button's name itself indicates what this button does. */}
      {loading ? (
        <Spinner
          accessibilityElementsHidden
          color={spinnerColor}
          importantForAccessibility="no-hide-descendants"
          size="sm"
        />
      ) : (
        icon
      )}
      <HeroButton.Label>{text}</HeroButton.Label>
    </HeroButton>
  );
}

/**
 * Link: HeroUI Native `LinkButton`, tag set as `accent-soft-foreground`, no underscores, following the official agreement example
 *. The link in the sentence is taken from `sm`, and it is referenced from the calling location and the surrounding text.
 * Listed in the same horizontal row that can be folded; `role` is defaulted to read as a link, only opening the dialog box for instructions. `button`
 * `label` Translated according to interface copy; when it contains data (service provider display name), pass `localize={false}`.
 */
export function TextLink({
  label,
  onPress,
  size,
  role = 'link',
  localize = true,
  style,
  labelStyle,
}: {
  label: string;
  onPress(): void;
  size?: 'sm' | 'md';
  role?: 'link' | 'button';
  localize?: boolean;
  style?: StyleProp<ViewStyle>;
  labelStyle?: StyleProp<TextStyle>;
}): React.JSX.Element {
  const locale = useLocale();
  const text = localize ? translate(locale, label) : label;
  return (
    <LinkButton
      accessibilityLabel={text}
      accessibilityRole={role}
      hitSlop={8}
      onPress={onPress}
      size={size}
      style={style}
    >
      <LinkButton.Label className="text-accent-soft-foreground" style={labelStyle}>
        {text}
      </LinkButton.Label>
    </LinkButton>
  );
}

/**
 * Single or multiple line input fields: HeroUI `Input` (no stroke effect; the focus is indicated by a ring around it). Can be placed at the bottom of the page, with `primary` background color (`field` background color with shadow effect).
 * Select `secondary` (`default` with a gray background) in the bottom panel, which is the same as the official panel and form pop-up.
 */
export function Field({
  value,
  onChangeText,
  placeholder,
  keyboardType,
  secureTextEntry,
  autoFocus,
  maxLength,
  multiline,
  prose = false,
  disabled = false,
  inputRef,
  bare = false,
  onFocusChange,
}: {
  value: string;
  onChangeText(text: string): void;
  placeholder: string;
  keyboardType?: KeyboardTypeOptions;
  secureTextEntry?: boolean;
  autoFocus?: boolean;
  maxLength?: number;
  multiline?: boolean;
  /** Segmented natural language (feedback text): Capitalize the beginning of sentences and allow system correction as usual; disable both for emails, terms, and search terms by default. */
  prose?: boolean;
  disabled?: boolean;
  /** The input box should be focused when the call site decides to do so (not using `autoFocus` in the bottom panel, see `Sheet`'s `onOpened`). */
  inputRef?: React.Ref<TextInput>;
  /** Embedded in a container with a custom background and outline: no need to draw the background, borders, or padding; focus is handled by the container (via `onFocusChange`). */
  bare?: boolean;
  onFocusChange?(focused: boolean): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const locale = useLocale();
  const inSheet = useContext(InSheet);
  return (
    <Input
      autoCapitalize={prose ? 'sentences' : 'none'}
      autoCorrect={prose}
      autoFocus={autoFocus}
      isDisabled={disabled}
      keyboardType={keyboardType}
      maxLength={maxLength}
      multiline={multiline}
      onBlur={() => onFocusChange?.(false)}
      onChangeText={onChangeText}
      onFocus={() => onFocusChange?.(true)}
      placeholder={translate(locale, placeholder)}
      ref={inputRef}
      secureTextEntry={secureTextEntry}
      style={[styles.field, multiline && styles.multiline, bare && styles.fieldBare]}
      value={value}
      variant={inSheet ? 'secondary' : 'primary'}
    />
  );
}

/** Error beside field or group: HeroUI field error style (`danger`). The call parameter is passed as a whole sentence formatted according to the current language. */
export function ErrorText({
  children,
  center = false,
}: {
  children: string;
  center?: boolean;
}): React.JSX.Element {
  return (
    <FieldError isInvalid styles={center ? { text: { textAlign: 'center' } } : undefined}>
      {children}
    </FieldError>
  );
}

/**
 * Card: When all child nodes are `Row`, it is considered HeroUI `ListGroup`, and `Separator` is automatically inserted between lines.
 * The rest is HeroUI `Card` (`surface` bottom, rounded corners of HeroUI and `surface-shadow`), with padding provided by the calling location.
 */
export function Card({
  children,
  style,
  variant = 'default',
}: {
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
  variant?: 'default' | 'secondary' | 'tertiary' | 'transparent';
}): React.JSX.Element {
  const items = React.Children.toArray(children);
  if (items.length > 0 && items.every((item) => React.isValidElement(item) && item.type === Row)) {
    return (
      <ListGroup style={style} variant={variant}>
        {items.map((item, index) => (
          <React.Fragment key={(item as React.ReactElement).key ?? index}>
            {index > 0 ? <Separator className="mx-4" /> : null}
            {item}
          </React.Fragment>
        ))}
      </ListGroup>
    );
  }
  return (
    <HeroCard style={[style, explicitPadding(style)]} variant={variant}>
      {children}
    </HeroCard>
  );
}

/**
 * Uniwind has transformed the `padding` attribute available in HeroUI cards into values along the four sides: top, bottom, left, and right. In RN, however, the single-sided attributes are given more importance than others.
 * Abbreviations like `padding` and `paddingHorizontal` cause all the internal margins to be invalidated at the call site, and the content edges are rounded off.
 * Here, the padding at the call site is also expanded into four single-sided values (not specified otherwise, so it defaults to 0; the card padding is determined by the call site), allowing them to compete in order.
 */
function explicitPadding(style: StyleProp<ViewStyle>): ViewStyle {
  const flat = StyleSheet.flatten(style) ?? {};
  const side = (...candidates: (ViewStyle['padding'] | undefined)[]) =>
    candidates.find((value) => value !== undefined) ?? 0;
  return {
    paddingTop: side(flat.paddingTop, flat.paddingVertical, flat.padding),
    paddingBottom: side(flat.paddingBottom, flat.paddingVertical, flat.padding),
    paddingLeft: side(flat.paddingLeft, flat.paddingStart, flat.paddingHorizontal, flat.padding),
    paddingRight: side(flat.paddingRight, flat.paddingEnd, flat.paddingHorizontal, flat.padding),
  };
}

/**
 * Header: Follow the official example for the App's Stack header (`headerTitleAlign: 'center'`)—the title is centered using HeroUI `h5`.
 * The title of the homepage should be replaced with a brand combination logo (placed at the same position as the logo on the official homepage). On the left side of the secondary page, there is a back button; on the right side, a page action can be displayed.
 * The left and right sides are of equal width, and the title is always centered. The four bottom columns on each page have the same format as all secondary pages.
 * The return option consists of a HeroUI ghost icon button. The icon uses linear icons instead of characters.
 * Attached by `header` of `Screen` outside the scroll area, not scrolling with the content.
 */
export function PageHeader({
  title,
  brand = false,
  onBack,
  backDisabled = false,
  action,
}: {
  /** Page title, translated according to the interface copy; not required when `brand` is passed for the homepage. */
  title?: string;
  /** Homepage: The title bar displays the brand combination logo. */
  brand?: boolean;
  /** Return of secondary page; no transmission of the bottom bar root page. */
  onBack?: () => void;
  backDisabled?: boolean;
  action?: React.ReactNode;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const locale = useLocale();
  return (
    <View style={styles.pageHeader}>
      <View style={styles.pageHeaderSide}>
        {onBack ? (
          <HeroButton
            accessibilityLabel={translate(locale, '返回')}
            hitSlop={8}
            isDisabled={backDisabled}
            isIconOnly
            onPress={onBack}
            size="sm"
            style={styles.pageHeaderBack}
            variant="ghost"
          >
            <Icon color={theme.foreground} name="chevron-left" size={24} />
          </HeroButton>
        ) : null}
      </View>
      <View style={styles.pageHeaderTitle}>
        {brand ? (
          <Wordmark height={24} />
        ) : (
          <Heading align="center" type="h5">
            {title ?? ''}
          </Heading>
        )}
      </View>
      <View style={[styles.pageHeaderSide, styles.pageHeaderAction]}>{action}</View>
    </View>
  );
}

/**
 * HeroUI `ListGroup` line: Prefix icon, title and description, value, trailing arrow. Icon at the beginning of the line uses color 20, trailing arrow uses a faded color 18.
 * The value is set to color number 14, which is the same as the official example for lists.
 *
 * The three text slots are translated by default according to the interface copy; they contain user content or runtime data (email, language name, version number,
 * When displaying the server-side name, it must be explicitly declared at the calling point, and the rendering part shall exit the translation according to the slot.
 *
 * Here, `title.includes('@')` was used to guess "don't flip through like an email" — the guess missed (display name, terms,
 * The target app names do not contain @) and are not extensible (`value`). There are no exit routes for declarative slot switches.
 * Make "This cell contains user content" a question that must be answered at the call site.
 */
export function Row({
  title,
  description,
  descriptionAccessory,
  value,
  onPress,
  icon,
  leading,
  avatarEmail,
  external = false,
  accessory,
  danger = false,
  titleIsUserContent = false,
  descriptionIsUserContent = false,
  valueIsUserContent = false,
}: {
  title: string;
  description?: string;
  descriptionAccessory?: React.ReactNode;
  value?: string;
  onPress?: () => void;
  /** Linehead linear icon (present on each row of the account page, aligned with Typeless). */
  icon?: IconName;
  /** Short texts at the beginning of lines (steps to enable the keyboard page), completed as neutral `Chip` for HeroUI; icons should be set to `icon`. */
  leading?: string;
  avatarEmail?: string;
  /** Open external page: The line ends with an upward-facing arrow instead of ›. */
  external?: boolean;
  /** Custom controls at the end of the line (such as switches), occupying the arrow position. */
  accessory?: React.ReactNode;
  /** Destructive Entry (Account Deletion): The title is set as `danger`, which is synonymous with the dangerous variant of the HeroUI menu item. */
  danger?: boolean;
  titleIsUserContent?: boolean;
  descriptionIsUserContent?: boolean;
  valueIsUserContent?: boolean;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const locale = useLocale();
  const suffix =
    accessory ??
    (external ? (
      <Icon color={theme.muted} name="external-link" size={18} />
    ) : onPress ? (
      <Icon color={theme.muted} name="chevron-right" size={18} />
    ) : null);
  const body = (
    <>
      {icon ? (
        <ListGroup.ItemPrefix>
          <Icon color={theme.foreground} name={icon} size={20} />
        </ListGroup.ItemPrefix>
      ) : null}
      {avatarEmail ? (
        <ListGroup.ItemPrefix>
          <View
            style={{
              width: 44,
              height: 44,
              alignItems: 'center',
              justifyContent: 'center',
              borderRadius: 12,
              backgroundColor: theme.accent,
            }}
          >
            <Text
              localize={false}
              style={{ color: theme.accentForeground, fontWeight: '600', fontSize: 20 }}
            >
              {Array.from(avatarEmail)[0]?.toUpperCase()}
            </Text>
          </View>
        </ListGroup.ItemPrefix>
      ) : null}
      {leading ? (
        <ListGroup.ItemPrefix>
          <Chip color="default" size="sm" variant="secondary">
            <Chip.Label>{leading}</Chip.Label>
          </Chip>
        </ListGroup.ItemPrefix>
      ) : null}
      <ListGroup.ItemContent>
        <ListGroup.ItemTitle style={danger ? styles.rowTitleDanger : undefined}>
          {titleIsUserContent ? title : translate(locale, title)}
        </ListGroup.ItemTitle>
        {descriptionAccessory ??
          (description ? (
            <ListGroup.ItemDescription style={styles.rowDescription}>
              {descriptionIsUserContent ? description : translate(locale, description)}
            </ListGroup.ItemDescription>
          ) : null)}
      </ListGroup.ItemContent>
      {value ? (
        <Text localize={!valueIsUserContent} numberOfLines={1} style={styles.rowValue}>
          {value}
        </Text>
      ) : null}
      {suffix ? <ListGroup.ItemSuffix>{suffix}</ListGroup.ItemSuffix> : null}
    </>
  );
  if (!onPress) return <View style={styles.row}>{body}</View>;
  return (
    <ListGroup.Item
      accessibilityRole="button"
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
    >
      {body}
    </ListGroup.Item>
  );
}

/**
 * Switch row in the card: HeroUI `ControlField` (can be clicked across the row) with `Label` and `Switch` indicators.
 * Read the entire line as a switch.
 */
export function SwitchRow({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange(value: boolean): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const locale = useLocale();
  const text = translate(locale, label);
  return (
    <ControlField
      accessibilityLabel={text}
      accessibilityRole="switch"
      accessibilityState={{ checked: value }}
      isSelected={value}
      onSelectedChange={onChange}
      style={styles.controlRow}
    >
      <Label style={styles.controlLabel}>{text}</Label>
      <ControlField.Indicator />
    </ControlField>
  );
}

/**
 * Progress bar: HeroUI Native does not have a progress component. It is drawn semantically according to HeroUI — `default` track, with the default value set to `accent`.
 * (color “Emphasize Blue” progress indicator); Limits and other related settings are represented by corresponding status colors.
 */
export function Progress({ value, tint }: { value: number; tint?: string }): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return (
    <View style={styles.progress}>
      <View
        style={[
          styles.progressFill,
          { width: `${Math.max(0, Math.min(1, value)) * 100}%` },
          tint ? { backgroundColor: tint } : null,
        ]}
      />
    </View>
  );
}

/**
 * Segmented control for in-page filtering: The primary variant of HeroUI `Tabs`, identical to the desktop Hub—`default` pill track.
 * Selected items appear as `segment` pills; unselected items have only text. The track is placed on the left, with each segment taken according to the label, filling the entire line without division.
 *. Options can be preceded by a marker (dictionary source tag), and the tag line serves as an example.
 */
export function SegmentedTabs<TKey extends string>({
  value,
  options,
  onChange,
}: {
  value: TKey;
  options: readonly { key: TKey; label: string; icon?: React.ReactNode }[];
  onChange(key: TKey): void;
}): React.JSX.Element {
  const locale = useLocale();
  return (
    <Tabs onValueChange={(key) => onChange(key as TKey)} value={value} variant="primary">
      <Tabs.List>
        <Tabs.Indicator />
        {options.map((option) => (
          <Tabs.Trigger
            key={option.key}
            accessibilityLabel={translate(locale, option.label)}
            value={option.key}
          >
            {option.icon}
            <Tabs.Label numberOfLines={1}>{translate(locale, option.label)}</Tabs.Label>
          </Tabs.Trigger>
        ))}
      </Tabs.List>
    </Tabs>
  );
}

/**
 * Clickable short label: HeroUI `Chip`. Selected value indicates accent soft background, unselected value indicates neutral `default`.
 * `localize={false}`: The tag has been formatted in the current language at the call site (or it is already data), no need to re-parse the dictionary.
 * `removable`: Tap to remove this one. The label is followed by a linear cross of the same color as the label (the closing symbol in the official Chip example). No Unicode «×» is required.
 */
export function Pill({
  label,
  selected,
  onPress,
  localize = true,
  removable = false,
}: {
  label: string;
  selected?: boolean;
  onPress?: () => void;
  localize?: boolean;
  removable?: boolean;
}): React.JSX.Element {
  const locale = useLocale();
  const [selectedForeground, plainForeground] = useThemeColor([
    'accent-soft-foreground',
    'default-soft-foreground',
  ]);
  return (
    <Chip
      accessibilityHint={removable ? translate(locale, '移除') : undefined}
      color={selected ? 'accent' : 'default'}
      disabled={!onPress}
      onPress={onPress}
      variant={selected ? 'soft' : 'secondary'}
    >
      <Chip.Label>{localize ? translate(locale, label) : label}</Chip.Label>
      {removable ? (
        <Icon color={selected ? selectedForeground : plainForeground} name="close" size={12} />
      ) : null}
    </Chip>
  );
}

/**
 * Shell of option list: Place the official RadioGroup example on `Surface`, with 4 elements above and below each item on `Separator`;
 * In the bottom panel, the items are directly arranged on the panel according to the official settings, without being enclosed in cards. There are 16 spaces above and below each item in the `Separator` format.
 */
function OptionShell({ children }: { children: React.ReactNode }): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  return useContext(InSheet) ? (
    <View>{children}</View>
  ) : (
    <Surface style={styles.optionSurface}>{children}</Surface>
  );
}

function OptionSeparator(): React.JSX.Element {
  return <Separator className={useContext(InSheet) ? 'my-4' : 'my-1'} />;
}

/**
 * Single-choice list: Each item of `RadioGroup` is `RadioGroup.Item` ((`Label` and optional `Description` on the left, `Radio` on the right)).
 * The "Single Selection" and "Selected" states for reading mode are handled by the component; the panel uses `secondary` variant (same as the official settings panel).
 * Tags and descriptions are formatted in the current language by the calling party (language name and service name are data, interface text is processed first by translate).
 */
export function RadioList<TValue extends string>({
  priceColumn = false,
  value,
  options,
  onChange,
  disabled = false,
}: {
  priceColumn?: boolean;
  value: TValue | undefined;
  options: readonly { value: TValue; label: string; description?: string }[];
  onChange(value: TValue): void;
  disabled?: boolean;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const inSheet = useContext(InSheet);
  return (
    <OptionShell>
      <RadioGroup
        className={inSheet ? 'gap-0' : undefined}
        isDisabled={disabled}
        onValueChange={(next) => onChange(next as TValue)}
        value={value}
        variant={inSheet ? 'secondary' : 'primary'}
      >
        {options.map((option, index) => (
          <React.Fragment key={option.value}>
            {index > 0 ? <OptionSeparator /> : null}
            <RadioGroup.Item
              value={option.value}
              style={
                priceColumn
                  ? {
                      padding: 12,
                      borderRadius: 12,
                      borderWidth: 1,
                      borderColor: value === option.value ? theme.accent : theme.border,
                    }
                  : undefined
              }
            >
              <View style={styles.optionText}>
                <Label>{option.label}</Label>
                {!priceColumn && option.description ? (
                  <Description>{option.description}</Description>
                ) : null}
              </View>
              {priceColumn ? <Label>{option.description}</Label> : null}
              <Radio />
            </RadioGroup.Item>
          </React.Fragment>
        ))}
      </RadioGroup>
    </OptionShell>
  );
}

/**
 * Multiple Selection List: Each item is a HeroUI `ControlField` (can be selected in a row) with `Label`, optional `Description`, and `Checkbox`.
 * The check box in the panel is set to `secondary`. The screen reader reads the entire line as a check box, and the name is set to `accessibilityLabel` (default is the label).
 */
export function CheckList({
  options,
  onToggle,
}: {
  options: readonly {
    key: string;
    label: string;
    description?: string;
    checked: boolean;
    disabled?: boolean;
    accessibilityLabel?: string;
  }[];
  onToggle(key: string): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const inSheet = useContext(InSheet);
  return (
    <OptionShell>
      {options.map((option, index) => (
        <React.Fragment key={option.key}>
          {index > 0 ? <OptionSeparator /> : null}
          <ControlField
            accessibilityLabel={option.accessibilityLabel ?? option.label}
            accessibilityRole="checkbox"
            accessibilityState={{ checked: option.checked, disabled: option.disabled === true }}
            isDisabled={option.disabled === true}
            isSelected={option.checked}
            onSelectedChange={() => onToggle(option.key)}
            style={inSheet ? undefined : styles.checkRow}
          >
            <View style={styles.optionText}>
              <Label>{option.label}</Label>
              {option.description ? <Description>{option.description}</Description> : null}
            </View>
            <ControlField.Indicator variant="checkbox">
              {/* HeroUI draws the tick by animating the SVG stroke offset; React Native for OpenHarmony does not
                  apply that animated prop, so the tick never appears. HarmonyOS uses the static tick instead. */}
              <Checkbox
                animation={IS_HARMONY ? 'disable-all' : undefined}
                variant={inSheet ? 'secondary' : 'primary'}
              />
            </ControlField.Indicator>
          </ControlField>
        </React.Fragment>
      ))}
    </OptionShell>
  );
}

/**
 * Bottom Menu: The bottom panel of HeroUI `Menu`. According to the official example, it can include one line of `Menu.Label` subtitles. Each item consists of 16 shaded icons arranged horizontally.
 * Text comes after (either all or none of a group), the destructive item takes the `danger` variant, separated by a horizontal separator (components「bottom panel) before.
 * Same as the official version, no "Cancel" option: Select an item to hide the menu before execution; Tap the mask, scroll down, and use the Android back button (built-in in HeroUI) to hide the menu.
 * The VoiceOver double-tap Z exit gesture for screen readers is captured by `EscapeToClose`, and it also only retracts.
 * The selected action is initiated only after the menu is completely closed, to prevent subsequent panels from overlapping the currently closing native menu.
 * Each item within the panel has its own independent accessibility focus.
 */
/**
 * VoiceOver Exit Gesture (Double-Tap Z for Reading Mode): The system searches for a handler above the current focus along the view hierarchy. The panel content can be caught by the handler above this layer.
 * The View of the processing function should be flattened by the renderer instead of being rendered as a native view; `collapsable={false}` is required.
 * It is not also a screen reader-friendly element, as the various items in the panel are not combined into one. The back button in Android is handled by the HeroUI panel itself.
 */
function EscapeToClose({
  onClose,
  children,
  style,
}: {
  onClose(): void;
  children: React.ReactNode;
  style?: StyleProp<ViewStyle>;
}): React.JSX.Element {
  return (
    <View collapsable={false} onAccessibilityEscape={onClose} style={style}>
      {children}
    </View>
  );
}

/** An item in the menu: The icon before the item can be omitted (either all or none of a set of menu items); items that are not available currently are listed as usual, following the HeroUI `isDisabled` convention. */
export interface MenuEntry {
  key: string;
  label: string;
  icon?: IconName;
  danger?: boolean;
  disabled?: boolean;
  onSelect(): void;
}

/** Menu items: the icon comes first, followed by the text, with a separator line between destructive items; select to collapse the menu before execution. */
function MenuEntries({
  items,
  onSelect,
}: {
  items: readonly MenuEntry[];
  onSelect(action: () => void): void;
}): React.JSX.Element {
  const theme = useTheme();
  const locale = useLocale();
  return (
    <>
      {items.map((item, index) => (
        <React.Fragment key={item.key}>
          {item.danger && index > 0 && !items[index - 1]!.danger ? (
            <Separator className="mx-2 mt-2 mb-3" />
          ) : null}
          <Menu.Item
            accessibilityLabel={translate(locale, item.label)}
            accessibilityRole="button"
            isDisabled={item.disabled === true}
            onPress={() => onSelect(item.onSelect)}
            shouldCloseOnSelect={false}
            variant={item.danger ? 'danger' : 'default'}
          >
            {item.icon ? (
              <Icon color={item.danger ? theme.danger : theme.muted} name={item.icon} size={16} />
            ) : null}
            <Menu.ItemTitle>{translate(locale, item.label)}</Menu.ItemTitle>
          </Menu.Item>
        </React.Fragment>
      ))}
    </>
  );
}

export function MenuSheet({
  visible,
  label,
  items,
  backdrop = false,
  onClose,
}: {
  visible: boolean;
  /** A small heading at the beginning of the menu (HeroUI `Menu.Label`), explaining what this set of options is used for; translated according to the interface copy. */
  label?: string;
  items: readonly MenuEntry[];
  /** Enable theme mask color when activated, otherwise still intercept touch events but remain transparent. */
  backdrop?: boolean;
  onClose(): void;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const locale = useLocale();
  const backdropColor = useThemeColor('backdrop');
  const pendingAction = useRef<(() => void) | null>(null);
  return (
    <Menu
      isOpen={visible}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      presentation="bottom-sheet"
    >
      <Menu.Portal>
        <Menu.Content
          dimColor={backdrop ? backdropColor : undefined}
          dimOpacity={backdrop ? 1 : 0}
          onDidDismiss={() => {
            const action = pendingAction.current;
            pendingAction.current = null;
            action?.();
          }}
          presentation="bottom-sheet"
        >
          <EscapeToClose onClose={onClose}>
            <View accessible={false}>
              {label ? (
                <Menu.Label style={styles.menuLabel}>{translate(locale, label)}</Menu.Label>
              ) : null}
              <MenuEntries
                items={items}
                onSelect={(action) => {
                  if (pendingAction.current) return;
                  pendingAction.current = action;
                  onClose();
                }}
              />
            </View>
          </EscapeToClose>
        </Menu.Content>
      </Menu.Portal>
    </Menu>
  );
}

/** The space around the scroll content of the long panel is reserved for input box focus outline; it must be no less than the outline width and less than the inner margin of the panel content area. */
const SHEET_FOCUS_RING_GUTTER = 4;

/** The long panel occupies almost the entire screen, while the short panels adjust their height according to content. */
const SHEET_DETENTS = { full: [0.92], content: ['auto'] } satisfies Record<
  'full' | 'content',
  React.ComponentProps<typeof BottomSheet>['detents']
>;

/**
 * Page-based Panel: HeroUI `BottomSheet` (`overlay` at the bottom, `backdrop` mask, slide down or click the mask to close).
 * Panel header according to the official specification: `BottomSheet.Title` and optional `BottomSheet.Description` (4 units apart, 24 units below), on the right side
 * `BottomSheet.Close`. Panels with few options (`size="content"`) have their heights determined by their content;
 * The panel with search or long lists (default `full`) occupies nearly the entire screen. The main content is placed within the scrolling container of the panel itself, and keyboard input is handled by the native panel.
 * The input fields, radio buttons, and multiple-choice options in the panel have been transformed from `InSheet` to `secondary`.
 */
export function Sheet({
  visible,
  title,
  description,
  size = 'full',
  dismissible = true,
  onClose,
  onOpened,
  children,
}: {
  visible: boolean;
  title: string;
  /** A note under the title in the panel header, translated according to the UI copy. */
  description?: string;
  size?: 'content' | 'full';
  /**
   * If it is set to false, the panel cannot be closed: masks, downward arrow, close button, Android back button, and screen-reader exit gestures all remain visible.
   * (Feedback is being sent and locked. Close it. feedback "Delivered").
   */
  dismissible?: boolean;
  onClose(): void;
  /**
   * Callback after the panel slides in place. The input box that should automatically pop up on the panel is focused here, no need for `autoFocus`:
   * During the opening animation, pressing the keyboard will cause the panel to move up a bit beyond the keyboard height, pushing the content along the edge of the screen.
   */
  onOpened?(): void;
  children: React.ReactNode;
}): React.JSX.Element {
  const theme = useTheme();
  const styles = useMemo(() => createStyles(theme), [theme]);
  const locale = useLocale();
  const backdropColor = useThemeColor('backdrop');
  const sheet = useRef<BottomSheetRef>(null);
  const scroll = useRef<React.ComponentRef<typeof ScrollView>>(null);
  const presented = useRef(false);
  const transition = useRef(Promise.resolve());
  const close = () => {
    if (dismissible) onClose();
  };
  const full = size === 'full';

  useEffect(() => {
    let current = true;
    // Native layer asynchronous retract. Wait for the previous operation to complete, then process the latest opening and closing request.
    transition.current = transition.current
      .then(async () => {
        if (!current || !sheet.current || presented.current === visible) return;
        presented.current = visible;
        if (visible) await sheet.current.present();
        else await sheet.current.dismiss();
      })
      .catch(() => {
        presented.current = !visible;
        devlog('error', 'sheet.transition_failed', { visible });
      });
    return () => {
      current = false;
    };
  }, [visible]);

  return (
    <BottomSheet
      ref={sheet}
      detents={SHEET_DETENTS[size]}
      dimColor={backdropColor}
      dimOpacity={1}
      dismissible={dismissible}
      onDidDismiss={() => {
        const wasPresented = presented.current;
        presented.current = false;
        if (wasPresented && visible) close();
      }}
      onDidPresent={() => {
        if (visible) onOpened?.();
      }}
      scrollableRef={full ? scroll : undefined}
      style={full ? styles.fixed : undefined}
    >
      <BottomSheet.Content accessible={false} className={full ? 'flex-1' : undefined}>
        <BottomSheet.Header isSticky={full}>
          <EscapeToClose onClose={close} style={styles.sheetHeader}>
            <View style={styles.sheetHeading}>
              <BottomSheet.Title>{translate(locale, title)}</BottomSheet.Title>
              {description ? (
                <BottomSheet.Description>{translate(locale, description)}</BottomSheet.Description>
              ) : null}
            </View>
            <BottomSheet.Close
              accessibilityLabel={translate(locale, '关闭')}
              isDisabled={!dismissible}
            />
          </EscapeToClose>
        </BottomSheet.Header>
        <BottomSheet.Body className={full ? 'flex-1' : undefined}>
          <EscapeToClose onClose={close} style={full ? styles.fixed : undefined}>
            <InSheet.Provider value>
              {full ? (
                <ScrollView
                  ref={scroll}
                  contentContainerStyle={styles.sheetBody}
                  style={styles.sheetScroll}
                  keyboardDismissMode="interactive"
                  keyboardShouldPersistTaps="handled"
                >
                  {children}
                </ScrollView>
              ) : (
                children
              )}
            </InSheet.Provider>
          </EscapeToClose>
        </BottomSheet.Body>
      </BottomSheet.Content>
    </BottomSheet>
  );
}

const createStyles = (theme: Theme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: theme.background },
    backdropImage: { width: '100%', height: '100%' },
    scroll: { flexGrow: 1 },
    fixed: { flex: 1 },
    // The left and right margins of the page are the same as the `px-5` value in the official list example.
    screenContent: { paddingHorizontal: 20, paddingBottom: 36, flexGrow: 1 },
    // The header is positioned outside the scroll area, and the content starts at position 8 below the header.
    screenContentBelowHeader: { paddingTop: 12 },
    entitlementFree: { fontSize: 13, lineHeight: 18, color: theme.muted, marginTop: 3 },
    entitlementPro: { marginTop: 4 },
    field: { fontSize: 16 },
    multiline: { minHeight: 120, paddingTop: 14, textAlignVertical: 'top' },
    // The focus state of the HeroUI input box has different border styles on Android and iOS: when both are disabled, the focus outline is only applied to the outer container.
    fieldBare: {
      backgroundColor: 'transparent',
      borderWidth: 0,
      borderColor: 'transparent',
      outlineWidth: 0,
      outlineColor: 'transparent',
      borderRadius: 0,
      paddingHorizontal: 0,
      paddingTop: 0,
      paddingBottom: 0,
      minHeight: 96,
      boxShadow: 'none',
    },
    // Page header height is 52, and the left and right margins are both 20; the width on both sides is 72 (enough space for buttons like "Edit"), ensuring the title is always centered.
    pageHeader: {
      minHeight: 52,
      paddingVertical: 4,
      paddingHorizontal: 20,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: theme.background,
    },
    pageHeaderSide: { width: 72, flexDirection: 'row', alignItems: 'center' },
    pageHeaderBack: { marginLeft: -8 },
    pageHeaderAction: { justifyContent: 'flex-end' },
    pageHeaderTitle: { flex: 1, alignItems: 'center' },
    row: { minHeight: 54, flexDirection: 'row', alignItems: 'center', padding: 16, gap: 12 },
    rowPressed: { backgroundColor: theme.default },
    rowTitleDanger: { color: theme.danger },
    rowDescription: { marginTop: 4 },
    rowValue: {
      fontSize: 14,
      lineHeight: 20,
      color: theme.muted,
      flexShrink: 1,
      maxWidth: '58%',
      textAlign: 'right',
    },
    progress: { height: 5, borderRadius: 3, backgroundColor: theme.default, overflow: 'hidden' },
    progressFill: { height: '100%', borderRadius: 3, backgroundColor: theme.accent },
    // Official switch line `py-4 px-4`: The same size as the list line, 16 in all four sides.
    controlRow: {
      minHeight: 56,
      paddingLeft: 16,
      paddingRight: 16,
      paddingTop: 16,
      paddingBottom: 16,
    },
    controlLabel: { flex: 1 },
    optionSurface: { paddingTop: 12, paddingBottom: 12, paddingLeft: 16, paddingRight: 16 },
    optionText: { flex: 1, gap: 2 },
    checkRow: { minHeight: 44 },
    sheetHeader: { flexDirection: 'row', alignItems: 'flex-start', gap: 12, marginBottom: 24 },
    sheetHeading: { flex: 1, gap: 4 },
    // The scroll container cuts the content along its own boundaries, while the outline of the input box (iOS' outline) is drawn outside the boundaries of the input box: the input box is positioned right next to the scroll content.
    // When scrolling left, right, or to the top, the edges of the outline will be cut off. Leave a margin of outline around the scrollable content, and then expand the scroll container outward by the same width to offset it.
    // The position and width of the content remain unchanged (the panel content area itself has a 20-pixel margin, which allows for this amount of space).
    sheetScroll: {
      marginHorizontal: -SHEET_FOCUS_RING_GUTTER,
      marginTop: -SHEET_FOCUS_RING_GUTTER,
    },
    sheetBody: {
      paddingHorizontal: SHEET_FOCUS_RING_GUTTER,
      paddingTop: SHEET_FOCUS_RING_GUTTER,
      paddingBottom: 50,
    },
    // `Menu.Label className="mb-1"` in the official bottom menu.
    menuLabel: { marginBottom: 4 },
  });
