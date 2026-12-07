import type { ReactNode } from 'react';
import { Icon, type IconifyIcon } from '@iconify/react/offline';
import arrowUp from '@iconify-icons/gravity-ui/arrow-up';
import arrowLeft from '@iconify-icons/gravity-ui/arrow-left';
import arrowRotateLeft from '@iconify-icons/gravity-ui/arrow-rotate-left';
import arrowUpRightFromSquare from '@iconify-icons/gravity-ui/arrow-up-right-from-square';
import ban from '@iconify-icons/gravity-ui/ban';
import bookOpen from '@iconify-icons/gravity-ui/book-open';
import check from '@iconify-icons/gravity-ui/check';
import chevronDown from '@iconify-icons/gravity-ui/chevron-down';
import chevronRight from '@iconify-icons/gravity-ui/chevron-right';
import chevronUp from '@iconify-icons/gravity-ui/chevron-up';
import circleExclamation from '@iconify-icons/gravity-ui/circle-exclamation';
import circleInfo from '@iconify-icons/gravity-ui/circle-info';
import circleQuestion from '@iconify-icons/gravity-ui/circle-question';
import clockArrowRotateLeft from '@iconify-icons/gravity-ui/clock-arrow-rotate-left';
import cloudSlash from '@iconify-icons/gravity-ui/cloud-slash';
import copy from '@iconify-icons/gravity-ui/copy';
import display from '@iconify-icons/gravity-ui/display';
import ellipsis from '@iconify-icons/gravity-ui/ellipsis';
import envelope from '@iconify-icons/gravity-ui/envelope';
import eye from '@iconify-icons/gravity-ui/eye';
import flag from '@iconify-icons/gravity-ui/flag';
import gear from '@iconify-icons/gravity-ui/gear';
import globe from '@iconify-icons/gravity-ui/globe';
import grip from '@iconify-icons/gravity-ui/grip';
import house from '@iconify-icons/gravity-ui/house';
import keyboard from '@iconify-icons/gravity-ui/keyboard';
import logoApple from '@iconify-icons/gravity-ui/logo-apple';
import magnifier from '@iconify-icons/gravity-ui/magnifier';
import microphone from '@iconify-icons/gravity-ui/microphone';
import pencil from '@iconify-icons/gravity-ui/pencil';
import person from '@iconify-icons/gravity-ui/person';
import pin from '@iconify-icons/gravity-ui/pin';
import plus from '@iconify-icons/gravity-ui/plus';
import sparklesFill from '@iconify-icons/gravity-ui/sparkles-fill';
import trashBin from '@iconify-icons/gravity-ui/trash-bin';
import xmark from '@iconify-icons/gravity-ui/xmark';

/**
 * Unique entry point for desktop functional icons.
 *
 * Using the official Gravity UI icon data, without modifying geometry or adjusting stroke effects; colored using currentColor, default size 16px.
 * The icon itself should be aria-hidden: the accessible name should be provided by the corresponding button or adjacent text.
 * New icons should be registered only here; exceptions not belonging to Gravity UI must be written in icon first.
 */
export interface IconProps {
  readonly size?: number;
  readonly className?: string;
}

export type IconComponent = (props: IconProps) => ReactNode;

export function gravityIcon(data: IconifyIcon): IconComponent {
  return function GravityIcon({ size = 16, className }: IconProps): ReactNode {
    return <Icon icon={data} width={size} height={size} className={className} aria-hidden="true" />;
  };
}

export const UserIcon = gravityIcon(person);
export const HomeIcon = gravityIcon(house);
export const HistoryIcon = gravityIcon(clockArrowRotateLeft);
export const DictionaryIcon = gravityIcon(bookOpen);
/** One of the dictionary source markers: Automatically added. Take the solid version, with the color color only visible when the font size is 13px or larger. */
export const SparkleIcon = gravityIcon(sparklesFill);
/** Dictionary source mark two: Manually added. Use a secondary text color to distinguish the graphic with the four-pointed star based on shape rather than color. */
export const PencilIcon = gravityIcon(pencil);
/** Mark for pinned items. */
export const PinIcon = gravityIcon(pin);
export const SearchIcon = gravityIcon(magnifier);
export const GearIcon = gravityIcon(gear);
export const InfoIcon = gravityIcon(circleInfo);
export const WarningIcon = gravityIcon(circleExclamation);
export const HelpIcon = gravityIcon(circleQuestion);
export const ExternalLinkIcon = gravityIcon(arrowUpRightFromSquare);
export const KeyboardIcon = gravityIcon(keyboard);
export const GlobeIcon = gravityIcon(globe);
export const MicIcon = gravityIcon(microphone);
export const ChevronRightIcon = gravityIcon(chevronRight);
export const ChevronDownIcon = gravityIcon(chevronDown);
export const ChevronUpIcon = gravityIcon(chevronUp);
export const ArrowLeftIcon = gravityIcon(arrowLeft);
export const ArrowUpIcon = gravityIcon(arrowUp);
/** Copy action of historical rows; after success, replace with CheckIcon for immediate confirmation. */
export const CopyIcon = gravityIcon(copy);
export const CheckIcon = gravityIcon(check);
export const TrashIcon = gravityIcon(trashBin);
/** "Details" of the historical row: Click "View" at the end of the HeroUI Pro order row, one eye. */
export const EyeIcon = gravityIcon(eye);
/** "Feedback" in the historical row: A flag. */
export const FlagIcon = gravityIcon(flag);
export const MoreIcon = gravityIcon(ellipsis);
export const CloseIcon = gravityIcon(xmark);
export const AppleIcon = gravityIcon(logoApple);
export const EnvelopeIcon = gravityIcon(envelope);
export const PlusIcon = gravityIcon(plus);
/** Drag handle. */
export const GripIcon = gravityIcon(grip);
/** Retry and recovery. */
export const RetryIcon = gravityIcon(arrowRotateLeft);
/** Privacy Promise for Permission Page: No retention, no training, historical data only on local device. */
export const NoRetentionIcon = gravityIcon(cloudSlash);
export const NoTrainingIcon = gravityIcon(ban);
export const LocalHistoryIcon = gravityIcon(display);
