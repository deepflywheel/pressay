import {
  DEFAULT_MY_PREFERENCES,
  normalizeDisplayLocaleOrDefault,
  type DisplayLocale,
  type MyPreferences,
} from '@pressay/contracts';
import {
  ACCOUNT_FILE_SCHEMA,
  type MOBILE_DEVICE_FILE_SCHEMA,
  type AccountFile,
  type MobileDeviceFile,
} from '@pressay/local-storage';
import {
  KEYBOARD_CATALOG,
  KEYBOARD_ENTRY_SCHEMA,
  LEGACY_VOICE_KEYBOARD_IDS,
  VOICE_KEYBOARD,
  catalogItem,
  type KeyboardEntry,
} from './keyboard-catalog';

/**
 * Mobile local storage JS-side rules.
 *
 * All file shapes are contained within the contract package `local/**` (`MOBILE_DEVICE_FILE_SCHEMA`, `AUTH_FILE_SCHEMA`)
 * `ACCOUNT_FILE_SCHEMA`, `KEYBOARD_FILE_SCHEMA`, historical merging and compression); the native layer only moves bytes.
 * Here are two things related to the mobile directory that should not be known by the contract:
 * - Keyboard list parsing by line: Only the line with an id outside the catalog is displayed, without clearing the entire table;
 * Interface language parsing chain: `device.localeOverride ?? account.preferences.locale ?? normalizedSystemLocale`.
 */

/** Normalized parsing of system interface language; the only source of system status updates (the localization rules). */
export function resolveSystemDisplayLocale(systemLocale = systemLocaleTag()): DisplayLocale {
  return normalizeDisplayLocaleOrDefault(systemLocale);
}

/** Original region strings of the system (`de-DE`, `zh-Hans-CN`); recommended keyboard layout to match them, without converging to a three-language interface language. */
export function systemLocaleTag(): string {
  return Intl.DateTimeFormat().resolvedOptions().locale;
}

/** Interface Language Parsing Chain: Local Overlay → Account Explicit Language → System. */
export function resolveDisplayLocale(
  device: Pick<MobileDeviceFile, 'localeOverride'>,
  account: Pick<AccountFile, 'preferences'> | null,
  systemLocale?: string,
): DisplayLocale {
  return (
    device.localeOverride ??
    account?.preferences?.locale ??
    resolveSystemDisplayLocale(systemLocale)
  );
}

/** `device.json` Projection in memory: The keyboard list has been parsed into objects by line, while other fields (including unknown fields passed directly) remain unchanged. */
type MobileDeviceFields = {
  [K in keyof typeof MOBILE_DEVICE_FILE_SCHEMA.shape]: MobileDeviceFile[K];
};
export type DeviceState = Omit<MobileDeviceFields, 'keyboards'> & { keyboards: KeyboardEntry[] } & {
  [key: string]: unknown;
};

/** Complete list of keyboard IDs in the directory: Voice is not in the directory, but it is the only non-IME element in the list. */
export function catalogKeyboardIds(): string[] {
  return KEYBOARD_CATALOG.map((item) => item.entry.id);
}

/**
 * Keyboard list parsing line by line (manage: Ignores elements with unknown IDs and records them. Does not clear the entire table or return to the default table;
 * catalog: IDs outside this directory are not allowed in the list.
 */
export function parseKeyboardRows(rows: readonly unknown[]): {
  keyboards: KeyboardEntry[];
  rejected: string[];
} {
  const keyboards: KeyboardEntry[] = [];
  const rejected: string[] = [];
  const seen = new Set<string>();
  for (const raw of rows) {
    // The two historical speech surfaces converge into a single speech surface; the second occurrence is deduplicated from seen.
    const legacyVoice =
      typeof raw === 'object' &&
      raw !== null &&
      (raw as { type?: unknown }).type === 'voice' &&
      typeof (raw as { id?: unknown }).id === 'string' &&
      LEGACY_VOICE_KEYBOARD_IDS.includes((raw as { id: string }).id);
    const row = legacyVoice ? VOICE_KEYBOARD : raw;
    const parsed = KEYBOARD_ENTRY_SCHEMA.safeParse(row);
    const id = parsed.success ? parsed.data.id : describeUnknownRow(row);
    const known =
      parsed.success && (parsed.data.type === 'voice' || catalogItem(parsed.data.id) !== undefined);
    if (!parsed.success || !known || seen.has(id)) {
      rejected.push(id);
      continue;
    }
    seen.add(id);
    keyboards.push(parsed.data);
  }
  return { keyboards, rejected };
}

function describeUnknownRow(row: unknown): string {
  if (
    typeof row === 'object' &&
    row !== null &&
    'id' in row &&
    typeof (row as { id: unknown }).id === 'string'
  ) {
    return (row as { id: string }).id;
  }
  return '(malformed)';
}

/** Projecting the `device.json` read from the contract into the memory state; only the keyboard section remains for line-level parsing. Field-level fault tolerance has been completed. */
export function parseDeviceFile(file: MobileDeviceFile): {
  device: DeviceState;
  rejectedKeyboardIds: string[];
} {
  const { keyboards, rejected } = parseKeyboardRows(file.keyboards);
  return { device: { ...file, keyboards }, rejectedKeyboardIds: rejected };
}

/** New device: Only voice is enabled, and the entire directory is marked as known. Thus, the default list always contains one item. */
export function defaultDeviceState(): DeviceState {
  return {
    localeOverride: null,
    quotaNoticeAcknowledgment: null,
    onboardingStep: 0,
    onboardingOwnerId: null,
    consentOwnerIds: [],
    consentOwnerId: null,
    keyboardHaptics: true,
    keyboards: [VOICE_KEYBOARD],
    keyboardsOptedOut: [],
    knownKeyboardIds: catalogKeyboardIds(),
    desktopBannerDismissed: false,
  };
}

/**
 * The newly added built-in keyboard is only recorded as a known set and is not automatically enabled: The directory can add dozens of languages at once.
 * Adding a list of old users results in dozens of transition bars appearing overnight; new keyboards can be added by users as needed in the settings.
 * The list is empty, which may indicate it has never been initialized: initialize the voice first.
 */
export function reconcileKeyboardsWithCatalog(device: DeviceState): DeviceState {
  const keyboards = device.keyboards.length > 0 ? device.keyboards : [VOICE_KEYBOARD];
  const catalog = catalogKeyboardIds();
  const known = new Set(device.knownKeyboardIds);
  const upToDate = known.size === catalog.length && catalog.every((id) => known.has(id));
  if (keyboards === device.keyboards && upToDate) return device;
  return { ...device, keyboards, knownKeyboardIds: catalog };
}

// MARK: account.json pending repost patch

/**
 * Local modification: Write the cache first, then perform PATCH; fields that fail the PATCH are recorded in `account.json`'s `pendingPatch`.
 * Next launch or resend to the foreground. Field shape reverts to the shared package `ACCOUNT_FILE_SCHEMA` (Invalid shape, entire version is rolled back to empty).
 * It is only reused here, no separate copy is created.
 * Choose disk storage instead of in-memory storage: The preference for processes that are killed after modification is exactly what is needed in offline scenarios. In-memory versions are equivalent to no storage at all.
 */
export type PendingPreferencesPatch = Partial<MyPreferences>;

export function readPendingPatch(file: AccountFile | null): PendingPreferencesPatch {
  if (!file) return {};
  return ACCOUNT_FILE_SCHEMA.shape.pendingPatch.parse(file.pendingPatch) ?? {};
}

export function withPendingPatch(file: AccountFile, pending: PendingPreferencesPatch): AccountFile {
  const next: Record<string, unknown> = { ...file };
  if (Object.keys(pending).length === 0) delete next.pendingPatch;
  else next.pendingPatch = pending;
  return next as AccountFile;
}

/**
 * Preferences when no login is available, account cache has not arrived, or there is no server response in the cache (`preferences` missing):
 * The only source of default values is the contract. Missing values are treated as null—showing default values.
 * The compression and other deletion operations are performed using `selectStoredRetention`, without using the default value here.
 */
export function preferencesOf(account: Pick<AccountFile, 'preferences'> | null): MyPreferences {
  return account?.preferences ?? DEFAULT_MY_PREFERENCES;
}
