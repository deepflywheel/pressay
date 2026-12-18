import React from 'react';
import { Image, type ImageStyle, type StyleProp } from 'react-native';

import eye from './icons/eye.png';
import arrowLeft from './icons/arrow-left.png';
import shieldCheck from './icons/shield-check.png';
import creditCard from './icons/credit-card.png';
import arrowsRotateRight from './icons/arrows-rotate-right.png';
import arrowUpRight from './icons/arrow-up-right.png';
import text from './icons/text.png';
import apple from './icons/apple.png';
import ban from './icons/ban.png';
import changelog from './icons/changelog.png';
import chat from './icons/chat.png';
import flag from './icons/flag.png';
import check from './icons/check.png';
import chevronLeft from './icons/chevron-left.png';
import chevronRight from './icons/chevron-right.png';
import close from './icons/close.png';
import cloudOff from './icons/cloud-off.png';
import copy from './icons/copy.png';
import dictionary from './icons/dictionary.png';
import dictionaryActive from './icons/dictionary-active.png';
import display from './icons/display.png';
import edit from './icons/edit.png';
import externalLink from './icons/external-link.png';
import gear from './icons/gear.png';
import globe from './icons/globe.png';
import grip from './icons/grip.png';
import help from './icons/help.png';
import history from './icons/history.png';
import historyActive from './icons/history-active.png';
import home from './icons/home.png';
import homeActive from './icons/home-active.png';
import info from './icons/info.png';
import keyboard from './icons/keyboard.png';
import lock from './icons/lock.png';
import mail from './icons/mail.png';
import mic from './icons/mic.png';
import more from './icons/more.png';
import pin from './icons/pin.png';
import plus from './icons/plus.png';
import quill from './icons/quill.png';
import remove from './icons/remove.png';
import search from './icons/search.png';
import smartphone from './icons/smartphone.png';
import sparkle from './icons/sparkle.png';
import trash from './icons/trash.png';
import user from './icons/user.png';
import userActive from './icons/user-active.png';

/**
 * Host app Function Icons: The same shape as the linear icons in the desktop Hub (icons/*.svg should specify the corresponding desktop icons).
 * Rasterized from scripts/generate-icons.mjs into PNG format, colored according to `tintColor` themes.
 * Stop using Unicode symbols for icons: The font fallback ⌕ and ⎘ differ at both ends and do not align with the desktop.
 */
const SOURCES = {
  eye,
  'arrow-left': arrowLeft,
  'shield-check': shieldCheck,
  'credit-card': creditCard,
  'arrows-rotate-right': arrowsRotateRight,
  'arrow-up-right': arrowUpRight,
  text,
  apple,
  ban,
  changelog,
  chat,
  check,
  'chevron-left': chevronLeft,
  'chevron-right': chevronRight,
  close,
  'cloud-off': cloudOff,
  copy,
  dictionary,
  'dictionary-active': dictionaryActive,
  display,
  edit,
  'external-link': externalLink,
  flag,
  gear,
  globe,
  grip,
  help,
  history,
  'history-active': historyActive,
  home,
  'home-active': homeActive,
  info,
  keyboard,
  lock,
  mail,
  mic,
  more,
  pin,
  plus,
  quill,
  remove,
  search,
  smartphone,
  sparkle,
  trash,
  user,
  'user-active': userActive,
} as const;

export type IconName = keyof typeof SOURCES;

export function Icon({
  name,
  color,
  size = 20,
  style,
}: {
  name: IconName;
  color: string;
  size?: number;
  style?: StyleProp<ImageStyle>;
}): React.JSX.Element {
  return (
    <Image
      source={SOURCES[name]}
      style={[{ width: size, height: size, tintColor: color }, style]}
    />
  );
}
