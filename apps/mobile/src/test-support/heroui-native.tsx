import React, {
  createContext,
  useContext,
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
} from 'react';
import {
  Image,
  Modal,
  Pressable,
  Text,
  TextInput,
  View,
  type AccessibilityRole,
} from 'react-native';

/**
 * Heroui-native test stub, used only for Vitest test cases
 * `vi.mock('heroui-native', () => import('../test-support/heroui-native'))` Access is restricted; production code should not be imported.
 *
 * The real components rely on Re animated, gestures, and native SVG modules, which cannot be loaded in Node. The proxy will break down each component used.
 * Semantically equivalent React Native hosts: Pressable is used for buttons, Text is used for text, TextInput is used for input fields, and Modal is used for dialogs.
 * The bottom panel and menu are the same name as the host `BottomSheet` / `Menu` (with `isOpen`). The accessibility and event properties provided at the call site are transferred as is.
 * The state attributes owned by HeroUI are transcribed according to HeroUI's own mapping (`isDisabled` → `disabled`, the selected states for single-choice and checkboxes →
 * `accessibilityState`, dialog box's `isOpen` → `visible`.
 * Therefore, test cases still assert the behavior of this App based on the host type and accessibility attributes, rather than the implementation of HeroUI.
 * The host name is taken from the substitute representation `react-native` used in the examples. The host name seen in each example is consistent with the substitute name used for that example.
 */

type Props = { children?: React.ReactNode } & Record<string, unknown>;

/** The style properties of HeroUI are meaningless on the host side. Remove them before passing, to prevent misuse as behavioral assertions in test cases. */
function hostProps(props: Props): Props {
  const {
    variant: _variant,
    size: _size,
    color: _color,
    isIconOnly: _isIconOnly,
    feedbackVariant: _feedbackVariant,
    animation: _animation,
    background: _background,
    isAnimatedStyleActive: _isAnimatedStyleActive,
    ...rest
  } = props;
  return rest;
}

/** HeroUI automatically wraps string child nodes into Label; the substitute also wraps them into Text, so the case can be found by looking for the text. */
function labelled(children: React.ReactNode): React.ReactNode {
  return typeof children === 'string' ? <Text>{children}</Text> : children;
}

function textDouble({ children, ...props }: Props): React.JSX.Element {
  return <Text {...hostProps(props)}>{children}</Text>;
}

function viewDouble({ children, ...props }: Props): React.JSX.Element {
  return <View {...hostProps(props)}>{children}</View>;
}

export const Avatar = Object.assign(
  ({ children, ...props }: Props) => {
    const items = React.Children.toArray(children);
    return <View {...hostProps(props)}>{items[0]}</View>;
  },
  {
    Image: (props: React.ComponentProps<typeof Image>) => <Image {...props} />,
    Fallback: viewDouble,
  },
);

function pressableDouble(role?: AccessibilityRole) {
  return function PressableDouble({
    children,
    isDisabled,
    disabled,
    ...props
  }: Props): React.JSX.Element {
    return (
      <Pressable
        accessibilityRole={role}
        {...hostProps(props)}
        disabled={Boolean(isDisabled ?? disabled)}
      >
        {labelled(children)}
      </Pressable>
    );
  };
}

function nothing(): null {
  return null;
}

export function HeroUINativeProvider({ children }: Props): React.JSX.Element {
  return <>{children}</>;
}

export const Button = Object.assign(pressableDouble('button'), {
  Label: textDouble,
  Background: nothing,
});

export const CloseButton = pressableDouble('button');

export const LinkButton = Object.assign(pressableDouble('button'), { Label: textDouble });

export const PressableFeedback = Object.assign(pressableDouble(), {
  Highlight: nothing,
  Ripple: nothing,
  Scale: viewDouble,
});

export const Typography = Object.assign(textDouble, {
  Heading: textDouble,
  Paragraph: textDouble,
  Code: textDouble,
});

export const Label = Object.assign(textDouble, { Text: textDouble });

export const Description = textDouble;

export const Card = Object.assign(viewDouble, {
  Header: viewDouble,
  Body: viewDouble,
  Footer: viewDouble,
  Title: textDouble,
  Description: textDouble,
});

export const Surface = viewDouble;

export const Separator = viewDouble;

/** Rotating and skeleton screens are just shapes: named hosts are created, test cases are found by component type, assertions wait for shapes rather than animations. */
export function Spinner({ children, ...props }: Props): React.JSX.Element {
  return <View {...hostProps(props)}>{children}</View>;
}

export function Skeleton({ children, isLoading = true, ...props }: Props): React.JSX.Element {
  return isLoading ? <View {...hostProps(props)} /> : <>{children}</>;
}

export const Chip = Object.assign(pressableDouble(), { Label: textDouble, Background: nothing });

export const ListGroup = Object.assign(viewDouble, {
  Item: pressableDouble(),
  ItemPrefix: viewDouble,
  ItemContent: viewDouble,
  ItemTitle: textDouble,
  ItemDescription: textDouble,
  ItemSuffix: viewDouble,
});

export function Input(props: Props): React.JSX.Element {
  const {
    isInvalid: _isInvalid,
    selectionColorClassName: _selection,
    placeholderColorClassName: _placeholder,
    ...rest
  } = props;
  return <TextInput {...hostProps(rest)} />;
}

/**
 * HeroUI InputOTP is a transparent TextInput stacked under several grids: The dummy only retains that input box (located at `textInputProps`).
 * Passed as is), the input callback is mapped to `onChange` according to HeroUI; the grid is only displayed, remaining empty.
 */
function InputOTPRoot({
  value,
  onChange,
  textInputProps,
  isDisabled,
  maxLength,
}: Props): React.JSX.Element {
  return (
    <TextInput
      {...(textInputProps as Props)}
      editable={!isDisabled}
      maxLength={maxLength as number | undefined}
      onChangeText={onChange as ((text: string) => void) | undefined}
      value={value as string | undefined}
    />
  );
}

export const InputOTP = Object.assign(InputOTPRoot, {
  Group: nothing,
  Slot: nothing,
  Separator: nothing,
});

/** HeroUI TextField simply delegates the validation state to the Input and FieldError container groups within it. */
export const TextField = viewDouble;

/** HeroUI TextArea is a default multi-line Input component. */
export function TextArea({ multiline = true, ...props }: Props): React.JSX.Element {
  return <Input multiline={multiline} {...props} />;
}

/** The theme color does not have a Uniwind context in Node: The dummy values are returned according to the signature of HeroUI (one value for a single name, and the same length array for arrays). */
export function useThemeColor(name: string | readonly string[]): string | string[] {
  return Array.isArray(name) ? name.map((item) => `theme:${item}`) : `theme:${name as string}`;
}

/** The prompt layer is only displayed once at the root of the app; the prompts in the test cases are handled by the respective instantiated `ui/Toast`. Here, only the identical empty manager is provided. */
export function useToast(): { toast: { show(): string; hide(): void }; isToastVisible: boolean } {
  return { toast: { show: () => '', hide: () => undefined }, isToastVisible: false };
}

const SearchContext = createContext<{ value?: string; onChange?: (value: string) => void }>({});

function SearchFieldRoot({ value, onChange, children, ...props }: Props): React.JSX.Element {
  const context = {
    value: value as string | undefined,
    onChange: onChange as ((value: string) => void) | undefined,
  };
  return (
    <SearchContext.Provider value={context}>
      <View {...hostProps(props)}>{children}</View>
    </SearchContext.Provider>
  );
}

function SearchFieldInput(props: Props): React.JSX.Element {
  const { value, onChange } = useContext(SearchContext);
  return (
    <TextInput
      accessibilityRole="search"
      {...hostProps(props)}
      onChangeText={onChange}
      value={value}
    />
  );
}

export const SearchField = Object.assign(SearchFieldRoot, {
  Group: viewDouble,
  SearchIcon: viewDouble,
  Input: SearchFieldInput,
  ClearButton: nothing,
});

export function FieldError({
  children,
  isInvalid,
  textProps,
  styles: _styles,
  classNames: _classNames,
  ...props
}: Props): React.JSX.Element | null {
  if (!isInvalid) return null;
  return (
    <View {...hostProps(props)}>
      {typeof children === 'string' ? <Text {...(textProps as Props)}>{children}</Text> : children}
    </View>
  );
}

export function Switch({
  isSelected,
  isDisabled,
  onSelectedChange,
  children: _children,
  ...props
}: Props): React.JSX.Element {
  const selected = Boolean(isSelected);
  return (
    <Pressable
      accessibilityRole="switch"
      accessibilityState={{ checked: selected, disabled: Boolean(isDisabled) }}
      {...hostProps(props)}
      disabled={Boolean(isDisabled)}
      onPress={() => (onSelectedChange as ((value: boolean) => void) | undefined)?.(!selected)}
    />
  );
}

const TabsContext = createContext<{ value?: string; onValueChange?: (value: string) => void }>({});

function TabsRoot({ value, onValueChange, children, ...props }: Props): React.JSX.Element {
  const context = {
    value: value as string | undefined,
    onValueChange: onValueChange as ((value: string) => void) | undefined,
  };
  return (
    <TabsContext.Provider value={context}>
      <View {...hostProps(props)}>{children}</View>
    </TabsContext.Provider>
  );
}

function TabsTrigger({ value, children, isDisabled, ...props }: Props): React.JSX.Element {
  const context = useContext(TabsContext);
  const selected = context.value === value;
  return (
    <Pressable
      accessibilityRole="tab"
      accessibilityState={{ selected }}
      {...hostProps(props)}
      disabled={Boolean(isDisabled)}
      onPress={() => context.onValueChange?.(value as string)}
    >
      {labelled(children)}
    </Pressable>
  );
}

export const Tabs = Object.assign(TabsRoot, {
  List: ({ children, ...props }: Props) => (
    <View accessibilityRole="tablist" {...hostProps(props)}>
      {children}
    </View>
  ),
  ScrollView: viewDouble,
  Indicator: nothing,
  Separator: nothing,
  Trigger: TabsTrigger,
  Label: textDouble,
  Content: viewDouble,
});

export const Alert = Object.assign(viewDouble, {
  Indicator: nothing,
  Content: viewDouble,
  Title: textDouble,
  Description: textDouble,
});

const DialogContext = createContext<{ onOpenChange?: (open: boolean) => void }>({});

function DialogRoot({ isOpen, onOpenChange, children }: Props): React.JSX.Element {
  const close = onOpenChange as ((open: boolean) => void) | undefined;
  return (
    <DialogContext.Provider value={{ onOpenChange: close }}>
      <Modal onRequestClose={() => close?.(false)} transparent visible={Boolean(isOpen)}>
        {children}
      </Modal>
    </DialogContext.Provider>
  );
}

function DialogOverlay({ isCloseOnPress = true, ...props }: Props): React.JSX.Element {
  const { onOpenChange } = useContext(DialogContext);
  return (
    <Pressable
      {...hostProps(props)}
      onPress={() => (isCloseOnPress ? onOpenChange?.(false) : undefined)}
    />
  );
}

/** Close button closes the dialog box according to HeroUI's behavior. */
function DialogClose(props: Props): React.JSX.Element {
  const { onOpenChange } = useContext(DialogContext);
  return (
    <Pressable
      accessibilityRole="button"
      {...hostProps(props)}
      onPress={() => onOpenChange?.(false)}
    />
  );
}

export const Dialog = Object.assign(DialogRoot, {
  Trigger: viewDouble,
  Portal: ({ children }: Props) => <>{children}</>,
  Overlay: DialogOverlay,
  Content: viewDouble,
  Title: textDouble,
  Description: textDouble,
  Close: DialogClose,
});

const RadioGroupContext = createContext<{
  value?: string;
  onValueChange?: (value: string) => void;
  isDisabled: boolean;
}>({ isDisabled: false });

function RadioGroupRoot({
  value,
  onValueChange,
  isDisabled,
  children,
  ...props
}: Props): React.JSX.Element {
  const context = {
    value: value as string | undefined,
    onValueChange: onValueChange as ((value: string) => void) | undefined,
    isDisabled: Boolean(isDisabled),
  };
  return (
    <RadioGroupContext.Provider value={context}>
      <View accessibilityRole="radiogroup" {...hostProps(props)}>
        {children}
      </View>
    </RadioGroupContext.Provider>
  );
}

function RadioGroupItem({ value, isDisabled, children, ...props }: Props): React.JSX.Element {
  const context = useContext(RadioGroupContext);
  const checked = context.value === value;
  const disabled = context.isDisabled || Boolean(isDisabled);
  return (
    <Pressable
      accessibilityRole="radio"
      accessibilityState={{ checked, disabled }}
      {...hostProps(props)}
      disabled={disabled}
      onPress={() => (disabled ? undefined : context.onValueChange?.(value as string))}
    >
      {labelled(children)}
    </Pressable>
  );
}

export const RadioGroup = Object.assign(RadioGroupRoot, { Item: RadioGroupItem });

export const Radio = Object.assign(() => null, { Indicator: nothing, IndicatorThumb: nothing });

export const Checkbox = Object.assign(() => null, { Indicator: nothing });

/** Clickable control line: Pressing the button will reverse the selected state to `onSelectedChange`. It does not respond when disabled, similar to HeroUI. */
function ControlFieldRoot({
  isSelected,
  isDisabled,
  onSelectedChange,
  children,
  ...props
}: Props): React.JSX.Element {
  const disabled = Boolean(isDisabled);
  return (
    <Pressable
      {...hostProps(props)}
      disabled={disabled}
      onPress={() =>
        disabled
          ? undefined
          : (onSelectedChange as ((value: boolean) => void) | undefined)?.(!isSelected)
      }
    >
      {children}
    </Pressable>
  );
}

export const ControlField = Object.assign(ControlFieldRoot, { Indicator: nothing });

const MenuContext = createContext<{ isOpen: boolean; onOpenChange?: (open: boolean) => void }>({
  isOpen: false,
});
const SheetDismissContext = createContext<() => void>(() => undefined);

/** The opening and closing are driven by ref. Both user-initiated closure and program-driven closure return onDidDismiss. */
const BottomSheetRoot = React.forwardRef(function BottomSheetRoot(
  { dismissible, onDidDismiss, children, ...props }: Props,
  ref,
) {
  const [isOpen, setOpen] = useState(false);
  const dismiss = () => {
    setOpen(false);
    (onDidDismiss as (() => void) | undefined)?.();
  };
  const tryDismiss = () => {
    if (dismissible !== false) dismiss();
  };
  useImperativeHandle(ref, () => ({
    present: async () => setOpen(true),
    dismiss: async () => dismiss(),
  }));
  return (
    <SheetDismissContext.Provider value={tryDismiss}>
      {React.createElement(
        'BottomSheet',
        { ...props, isOpen, dismissible, onDidDismiss: tryDismiss },
        children,
      )}
    </SheetDismissContext.Provider>
  );
});

function SheetClose({ isDisabled, ...props }: Props): React.JSX.Element {
  const dismiss = useContext(SheetDismissContext);
  return <Pressable {...hostProps(props)} disabled={Boolean(isDisabled)} onPress={dismiss} />;
}

export const BottomSheet = Object.assign(BottomSheetRoot, {
  Content: viewDouble,
  Header: viewDouble,
  Body: viewDouble,
  Title: textDouble,
  Description: textDouble,
  Close: SheetClose,
});

function MenuRoot({ isOpen, onOpenChange, children }: Props): React.JSX.Element {
  const open = Boolean(isOpen);
  const change = onOpenChange as ((open: boolean) => void) | undefined;
  return (
    <MenuContext.Provider value={{ isOpen: open, onOpenChange: change }}>
      {React.createElement('Menu', { isOpen: open, onOpenChange: change }, children)}
    </MenuContext.Provider>
  );
}

function MenuDismiss(props: Props): React.JSX.Element {
  const { onOpenChange } = useContext(MenuContext);
  return <Pressable {...hostProps(props)} onPress={() => onOpenChange?.(false)} />;
}

function MenuContent({ onDidDismiss, ...props }: Props): React.JSX.Element {
  const { isOpen } = useContext(MenuContext);
  const wasOpen = useRef(isOpen);
  useEffect(() => {
    const dismissed = wasOpen.current && !isOpen;
    wasOpen.current = isOpen;
    if (dismissed) (onDidDismiss as (() => void) | undefined)?.();
  }, [isOpen, onDidDismiss]);
  return viewDouble(props);
}

export const Menu = Object.assign(MenuRoot, {
  Trigger: viewDouble,
  Portal: ({ children }: Props) => <>{children}</>,
  Overlay: MenuDismiss,
  Content: MenuContent,
  Close: MenuDismiss,
  Group: viewDouble,
  Label: textDouble,
  Item: pressableDouble(),
  ItemTitle: textDouble,
  ItemDescription: textDouble,
  ItemIndicator: nothing,
});
