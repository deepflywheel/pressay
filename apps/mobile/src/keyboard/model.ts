import { translationLanguageName } from './translation-language-name';

/**
 * Keyboard Interface Model: The only line format for native → RN.
 *
 * Both native ends are only responsible for "interacting with the system" — recording arrangement, delivery, observation window, persistence, and host feature reading;
 * They converged the original direct view modification into this model, which was then sent to RN. Based on this model, RN created the entire interface.
 * The field names have the same name and meaning at both ends. The JSON serialized on the native side must be able to be read in losslessly by `parseKeyboardModel`.
 */

export type KeyboardKind = 'voice' | 'ime';

/** One item in the keyboard list is enabled; the order is the same as the order of the toggle bar and the slide toggle. */
export interface KeyboardEntry {
  readonly id: string;
  readonly kind: KeyboardKind;
  /** Short names on the toggle bar (`EN`, `拼`); the voice item is an empty string, and the interface displays a microphone icon. */
  readonly glyph: string;
}

/** Currently active typing surface; no typing surfaces listed, or the built-in English backdrops are used when safe input is detected. */
export interface TypingFace {
  readonly id: string;
  readonly layout: 'qwerty' | 'pinyin-qwerty';
  /** Bound engine schema; null indicates pure layout direct access, with candidate column capability bits always false. */
  readonly schema: string | null;
}

/** The label of `return` has only eight possible values; the rest fall under `return`. */
export type ReturnKeyType =
  | 'return'
  | 'go'
  | 'join'
  | 'next'
  | 'continue'
  | 'search'
  | 'send'
  | 'done';

/** The initial case is determined by the host input box characteristics; it is reset only when the host session changes or the keyboard is switched. */
export type AutoShift = 'off' | 'shifted' | 'locked';

/**
 * Voice Capsule Presentation (voice keyboard six states). State machine and text judgment remain native—they rely on...
 * Run mailbox, phase, and remaining duration; only carry the "what to draw".
 */
export interface VoicePresentation {
  readonly state:
    | 'idle'
    | 'arming'
    | 'hinting'
    /** Press and hold the capsule across the prompt threshold, the account has a common translation target: the entire keyboard is replaced with the translation target selection. */
    | 'choosing'
    | 'connecting'
    | 'listening'
    | 'stopping'
    | 'refining'
    | 'needsApp'
    | 'success'
    | 'failure';
  /** Status description has been localized according to the interface language. It can be placed in the title line, the “return” line, or anywhere else. The choice of placement is determined by the RN based on the desired status. */
  readonly text: string;
  /** Foreground color of the capsule icon and waveform. */
  readonly contentTone: 'onOverlay' | 'positive' | 'warning' | 'signal';
  /** Standby class status shows microphone; `micFilled` is true if it can be spoken directly (iOS standby ready), otherwise it is hollow. */
  readonly showMic: boolean;
  readonly micFilled: boolean;
  /** Recording: The capsule has grown into a large circle, with waveforms appearing. */
  readonly waving: boolean;
  /** Running: Secondary key hidden, toggle bar grayed out, top bar showing "aborted" ×. */
  readonly runActive: boolean;
  /**
   * Which picker `choosing` shows. `rewrite`: the "Write for me" key was held past the hint threshold and the
   * whole keyboard is replaced by the rewrite range picker. Absent: the capsule's translation target picker.
   */
  readonly picker?: 'rewrite';
  /**
   * The material a command run rewrites (selection at `T_press` or the rewrite range at `T_confirm`), only while it
   * connects or listens: the voice face switches to the edit layout and previews it (same as Typeless "Speak to edit").
   * Absent for dictation, translation and commands without material.
   */
  readonly editPreview?: string;
}

/** Rewrite ranges offered by the held "Write for me" key, in block order (left to right). */
export type RewriteScope = 'all' | 'paragraph';
export const REWRITE_SCOPES: readonly RewriteScope[] = ['all', 'paragraph'];

/** Read-only prompt at the top of the keyboard: Automatically retracts after 5 seconds, only returning to the host session where it was displayed. */
export interface KeyboardNotice {
  readonly dismissLabel?: string;
  /** Unique display each time; the action returns it, and the system rejects expired clicks based on this. */
  readonly id: number;
  readonly text: string;
  readonly action: string | null;
  /** Hint semantics: Errors are denoted as "error", abnormal interruptions and blockages are denoted as "warning", and normal notifications are denoted as "info". */
  readonly tone: 'info' | 'warning' | 'error';
  /** Normal prompts have no icons, while exceptions and blockages are indicated with circular exclamation marks. */
  readonly icon?: 'none' | 'alert';
}

export interface KeyboardModel {
  readonly platform: 'ios' | 'android';
  /** Total keyboard height (pt/dp): Determined by the native platform. Use it before the actual measured dimensions are available. */
  readonly height: number;
  readonly appearance: 'light' | 'dark';
  /** Interface language (three-language baseline) determines the static copy that comes with RN. */
  readonly locale: 'en-US' | 'zh-CN' | 'zh-TW';
  /** Host input session level: Changes discard the group character buffer and start over with a new host, case insensitive. */
  readonly hostGeneration: number;
  readonly keyboards: readonly KeyboardEntry[];
  readonly selectedId: string;
  /** Native adjudicated current face: Secure input mandatory typing face, voice face only appears when selected and not secure input. */
  readonly face: 'voice' | 'typing';
  readonly typing: TypingFace;
  readonly secureInput: boolean;
  /** iOS `needsInputModeSwitchKey`; Android permanently false. */
  readonly needsGlobe: boolean;
  readonly returnKey: ReturnKeyType;
  readonly autoShift: AutoShift;
  /**
   * The host field takes digits (number / phone): the typing face opens on the 123 layer. Only the HarmonyOS input
   * method reports it; absent means false (and the key stays absent, so the iOS / Android wire format is unchanged).
   */
  readonly numericField?: true;
  /** The first-time voice prompt has not been viewed yet: No prompt has been given to the right side of the idle top bar for switching time and space. */
  readonly voiceHintPending: boolean;
  readonly voice: VoicePresentation;
  readonly notice: KeyboardNotice | null;
  /** Guided Teaching: Only the practice pages of the host app are non-empty when displayed on the front end. */
  readonly coach: 'dictation' | 'translation' | 'command' | null;
  /** Language codes for common translation targets of accounts (up to 3 items, with a fixed order); empty if not readable, not logged in, or safe input is used. */
  readonly translationLanguages: readonly string[];
  /** Should switching teaching be implemented: Native five-item criteria and "Already Seen", Android always false. */
  readonly switchTutorial: boolean;
  /**
   * Undo / redo of the latest dictation (voice keyboard): `undo` while the text that run wrote can be taken back,
   * `redo` after it was taken back, null when there is nothing to undo. Native owns the state and clears it on any
   * key, a new run, or a new host session; absent on the wire means null.
   */
  readonly voiceEdit: VoiceEdit | null;
}

export type VoiceEdit = 'undo' | 'redo';

const RETURN_KEYS: readonly ReturnKeyType[] = [
  'return',
  'go',
  'join',
  'next',
  'continue',
  'search',
  'send',
  'done',
];
const VOICE_STATES: readonly VoicePresentation['state'][] = [
  'idle',
  'arming',
  'hinting',
  'choosing',
  'connecting',
  'listening',
  'stopping',
  'refining',
  'needsApp',
  'success',
  'failure',
];

type Json = Record<string, unknown>;

function record(value: unknown): Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Json)
    : {};
}

/**
 * Translate the language name in the recording prompt (surface runtime capsule field `translationLanguage`): Native language only includes the language code and `{language}` is left in the text.
 * The name is filled in using the same native language name as used in the selection language block; there is no difference in the two spellings. When the character is missing, the placeholder is replaced with nothing.
 */
function withTranslationLanguage(value: string, code: unknown): string {
  if (!value.includes('{language}')) return value;
  return value
    .replace('{language}', typeof code === 'string' && code ? translationLanguageName(code) : '')
    .replace(/ {2,}/gu, ' ');
}

function text(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback;
}

function flag(value: unknown): boolean {
  return value === true;
}

function count(value: unknown, fallback = 0): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value)
    ? (value as T)
    : fallback;
}

/** The upper limit of common translation targets for accounts. */
export const MAX_TRANSLATION_LANGUAGES = 3;

export const FALLBACK_TYPING: TypingFace = {
  id: 'ime:en-US:qwerty',
  layout: 'qwerty',
  schema: null,
};

export const IDLE_VOICE: VoicePresentation = {
  state: 'idle',
  text: '',
  contentTone: 'onOverlay',
  showMic: true,
  micFilled: true,
  waving: false,
  runActive: false,
};

/**
 * Tolerant reading: Fields that are native and provided will be ignored, while missing fields will take conservative defaults (no voice display, no prompt display).
 * Unreadable values must never be discarded—if the keyboard interface becomes blank due to a faulty field, the cost is much greater than missing a single function.
 */
export function parseKeyboardModel(raw: unknown): KeyboardModel {
  const root = record(typeof raw === 'string' ? safeJson(raw) : raw);
  const typing = record(root.typing);
  const voice = record(root.voice);
  const notice = root.notice === null || root.notice === undefined ? null : record(root.notice);
  const keyboards = Array.isArray(root.keyboards) ? root.keyboards.map(record) : [];
  return {
    platform: oneOf(root.platform, ['ios', 'android'] as const, 'ios'),
    height: count(root.height, 0),
    appearance: oneOf(root.appearance, ['light', 'dark'] as const, 'light'),
    locale: oneOf(root.locale, ['en-US', 'zh-CN', 'zh-TW'] as const, 'zh-CN'),
    hostGeneration: count(root.hostGeneration),
    keyboards: keyboards
      .filter((entry) => typeof entry.id === 'string' && entry.id.length > 0)
      .map((entry) => ({
        id: text(entry.id),
        kind: oneOf(entry.kind, ['voice', 'ime'] as const, 'ime'),
        glyph: text(entry.glyph),
      })),
    selectedId: text(root.selectedId),
    face: oneOf(root.face, ['voice', 'typing'] as const, 'typing'),
    typing: {
      id: text(typing.id, FALLBACK_TYPING.id),
      layout: oneOf(typing.layout, ['qwerty', 'pinyin-qwerty'] as const, 'qwerty'),
      schema: typeof typing.schema === 'string' && typing.schema.length > 0 ? typing.schema : null,
    },
    secureInput: flag(root.secureInput),
    needsGlobe: flag(root.needsGlobe),
    returnKey: oneOf(root.returnKey, RETURN_KEYS, 'return'),
    autoShift: oneOf(root.autoShift, ['off', 'shifted', 'locked'] as const, 'off'),
    ...(flag(root.numericField) ? { numericField: true as const } : {}),
    voiceHintPending: flag(root.voiceHintPending),
    coach:
      root.coach === 'dictation' || root.coach === 'translation' || root.coach === 'command'
        ? root.coach
        : null,
    translationLanguages: Array.isArray(root.translationLanguages)
      ? [
          ...new Set(
            root.translationLanguages.filter(
              (code): code is string => typeof code === 'string' && code.length > 0,
            ),
          ),
        ].slice(0, MAX_TRANSLATION_LANGUAGES)
      : [],
    switchTutorial: flag(root.switchTutorial),
    voiceEdit: root.voiceEdit === 'undo' || root.voiceEdit === 'redo' ? root.voiceEdit : null,
    voice: {
      state: oneOf(voice.state, VOICE_STATES, 'idle'),
      text: withTranslationLanguage(text(voice.text), voice.translationLanguage),
      contentTone: oneOf(
        voice.contentTone,
        ['onOverlay', 'positive', 'warning', 'signal'] as const,
        'onOverlay',
      ),
      showMic: voice.showMic === undefined ? true : flag(voice.showMic),
      micFilled: voice.micFilled === undefined ? true : flag(voice.micFilled),
      waving: flag(voice.waving),
      runActive: flag(voice.runActive),
      ...(voice.picker === 'rewrite' ? { picker: 'rewrite' as const } : {}),
      ...(typeof voice.editPreview === 'string' && voice.editPreview.length > 0
        ? { editPreview: voice.editPreview }
        : {}),
    },
    notice:
      notice && typeof notice.text === 'string'
        ? {
            id: count(notice.id),
            ...(typeof notice.dismissLabel === 'string'
              ? { dismissLabel: notice.dismissLabel }
              : {}),
            text: notice.text,
            action: typeof notice.action === 'string' ? notice.action : null,
            tone: oneOf(notice.tone, ['info', 'warning', 'error'] as const, 'info'),
            icon: oneOf(
              notice.icon,
              ['none', 'alert'] as const,
              notice.tone === 'error' || notice.tone === 'warning' ? 'alert' : 'none',
            ),
          }
        : null,
  };
}

function safeJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/** Snapshot of the C++ Session Core (ime/cpp/PressayRime.h `Snapshot::toJson`). */
export interface ImeSnapshot {
  readonly ready: boolean;
  readonly input: string;
  readonly preedit: string;
  readonly candidates: readonly { readonly text: string; readonly comment: string }[];
  readonly pageNo: number;
  readonly isLastPage: boolean;
  readonly highlighted: number;
  readonly commit: string;
}

export const IME_NOT_READY: ImeSnapshot = {
  ready: false,
  input: '',
  preedit: '',
  candidates: [],
  pageNo: 0,
  isLastPage: true,
  highlighted: 0,
  commit: '',
};

export function parseImeSnapshot(raw: unknown): ImeSnapshot {
  const root = record(typeof raw === 'string' ? safeJson(raw) : raw);
  const candidates = Array.isArray(root.candidates) ? root.candidates.map(record) : [];
  return {
    ready: flag(root.ready),
    input: text(root.input),
    preedit: text(root.preedit),
    candidates: candidates
      .map((item) => ({ text: text(item.text), comment: text(item.comment) }))
      .filter((item) => item.text),
    pageNo: count(root.pageNo),
    isLastPage: root.isLastPage === undefined ? true : flag(root.isLastPage),
    highlighted: count(root.highlighted),
    commit: text(root.commit),
  };
}
