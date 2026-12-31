/**
 * HarmonyOS IME controller (counterpart of Android `PressayKeyboardService`). It only talks to the system:
 * writes to the host, persists the selection, orchestrates recording and delivery. All UI is drawn by the
 * keyboard RN surface from the `buildModel()` model (mobile-keyboard-runtime.md, "single surface" section).
 *
 * Ported: keyboard roster and switching, typing and the pinyin engine, return semantics, initial
 * capitalization, secure-input detection, tap-to-speak (dictation) and level meter, press-and-hold translation
 * target picker, "Help me write" (command mode), final-text delivery with clipboard fallback, top read-once
 * notices, keyboard history (`history.keyboard.jsonl`, merged by the main app), recording from the press,
 * sealed dictation context, the dictionary observation window, the onboarding coach, the account's last
 * translation language, local safety recordings with file recovery, quota notices (with Upgrade Pro, which
 * opens the website's pricing page on HarmonyOS) and version notices from the shared client policy.
 */
import { voiceFailureText } from './VoiceFailure';
import ConfigurationConstant from '@ohos.app.ability.ConfigurationConstant';
import commonEventManager from '@ohos.commonEventManager';
import {
  KEYBOARD_HISTORY_CHANGED_EVENT,
  KEYBOARD_RUN_INSERTED_EVENT,
} from '../pressay/KeyboardEvents';
import deviceInfo from '@ohos.deviceInfo';
import display from '@ohos.display';
import hilog from '@ohos.hilog';
import i18n from '@ohos.i18n';
import inputMethodEngine from '@ohos.inputMethodEngine';
import pasteboard from '@ohos.pasteboard';
import vibrator from '@ohos.vibrator';
import bundleManager from '@ohos.bundle.bundleManager';
import type { InputMethodExtensionContext } from '@kit.IMEKit';
import { PressayStore } from '../pressay/PressayStore';
import util from '@ohos.util';
import {
  canWriteBack,
  judgeDictionaryCandidates,
  rememberTranslationLanguage,
  RewriteError,
  rewriteSelection,
  type PendingRewrite,
} from './ImeRewriteClient';
import type { CommandDelivery } from './ImeRewriteClient';
import { commandInstruction, instructionWithinLimit } from './CommandPolicy';
import { COMMAND_LIMITS, SPEECH_FALLBACK } from '../generated/PressayRunPhase.generated';
import { sealContext } from '../pressay/ContextSeal';
import {
  CLIENT_DOWNLOAD_URL,
  CLIENT_HEADER,
  CLIENT_VERSION,
  ClientPolicy,
  PolicyReason,
} from '../pressay/ClientPolicy';
import { sendClientEvent } from './ImeRunEvents';
import { deliveryEvent, runTerminalBody } from './RunEvents';
import type { RunFailureReason, RunTerminalName } from './RunEvents';
import { remainingSeconds, SPEECH_TICKET } from './VoiceRunPolicy';
import type { ClientAsrDiagnostics } from './VoiceRunPolicy';
import { initialShift } from './FieldPolicy';
import {
  REWRITE_CONTEXT_LIMIT,
  rewritePreview,
  rewriteSnapshot,
  rewriteScopeOf,
} from './RewriteRange';
import type { RewriteAnchor, RewriteRange, RewriteScope } from './RewriteRange';
import abilityAccessCtrl from '@ohos.abilityAccessCtrl';
import {
  QuotaNotice,
  QuotaSnapshot,
  quotaNoticeAfterDelivery,
  requestQuotaSnapshot,
  prepareGrant,
} from './ImeQuota';
import { RecordingStore } from '../pressay/RecordingStore';
import {
  containsInserted,
  DictionaryObservation,
  OBSERVATION_OPEN_DELAY_MS,
  OBSERVATION_POLL_MS,
  observationSnapshot,
} from './ImeDictionaryObservation';
import { DictationUndo, UndoStep } from './DictationUndo';
import { DictionaryUsage } from './ImeDictionaryUsage';
import { countWords, ImeVoiceSession, RunMode, RunResult, VoicePhase } from './ImeVoiceSession';
import { KeyboardActions, LEVEL_EVENT, MODEL_EVENT, keyboardBridge } from './KeyboardBridge';
import type { KeyboardRuntime } from './rnohContext';

/** Total keyboard height matches Android (android.md): 320 portrait, 300 landscape; all other geometry lives in
 * the RN surface. */
const KEYBOARD_HEIGHT_PORTRAIT_VP = 320;
const KEYBOARD_HEIGHT_LANDSCAPE_VP = 300;
const VOICE = 'voice';
const LEGACY_VOICE_IDS = ['voice-direct', 'voice-composer'];
const LAYOUT_QWERTY = 'qwerty';
const LAYOUT_PINYIN = 'pinyin-qwerty';
const IME_SCHEMA = 'zh_hans_pinyin';
const FALLBACK_TYPING_ID = 'ime:en-US:qwerty';
/** Typing keyboard ids implemented in the catalog (catalog.md); same table as Android `KNOWN_TYPING_IDS`. */
const KNOWN_TYPING_IDS = new Set<string>([
  'ime:en-US:qwerty',
  'ime:zh-CN:pinyin-qwerty',
  'ime:nl-NL:qwerty',
  'ime:es-ES:qwerty',
  'ime:es-MX:qwerty',
  'ime:id-ID:qwerty',
  'ime:pt-PT:qwerty',
  'ime:pt-BR:qwerty',
  'ime:fr-FR:azerty',
  'ime:fr-CA:qwerty',
  'ime:ru-RU:jcuken',
  'ime:de-DE:qwertz',
  'ime:hr:qwerty',
  'ime:hu:qwerty',
  'ime:et:qwerty',
  'ime:fi:qwerty',
  'ime:it:qwerty',
  'ime:lv-LV:qwerty',
  'ime:lt-LT:qwerty',
  'ime:ms-MY:qwerty',
  'ime:nb-NO:qwerty',
  'ime:pl-PL:qwerty',
  'ime:bg:standard',
  'ime:ca:qwerty',
  'ime:da:qwerty',
  'ime:ro-RO:qwerty',
  'ime:sk-SK:qwerty',
  'ime:sl-SI:qwerty',
  'ime:sr-RS:qwerty',
  'ime:sv-SE:qwerty',
  'ime:sw-KE:qwerty',
  'ime:tr-TR:qwerty',
  'ime:uk-UA:jcuken',
]);
/** Fields that start lowercase (`initialShift`): addresses, numbers, codes, user names and secrets. */
const LOWERCASE_PATTERNS: ReadonlySet<number> = new Set<number>([
  inputMethodEngine.PATTERN_NUMBER,
  inputMethodEngine.PATTERN_PHONE,
  inputMethodEngine.PATTERN_DATETIME,
  inputMethodEngine.PATTERN_EMAIL,
  inputMethodEngine.PATTERN_URI,
  inputMethodEngine.PATTERN_PASSWORD,
  inputMethodEngine.PATTERN_PASSWORD_NUMBER,
  inputMethodEngine.PATTERN_PASSWORD_SCREEN_LOCK,
  inputMethodEngine.PATTERN_USER_NAME,
  inputMethodEngine.PATTERN_NEW_PASSWORD,
  inputMethodEngine.PATTERN_NUMBER_DECIMAL,
  inputMethodEngine.PATTERN_ONE_TIME_CODE,
]);
const NOTICE_VISIBLE_MS = 5000;
/**
 * How long a run still on the input method's own microphone keeps recording after the keyboard hides (see
 * `detachOrCancelRun`): well inside the 9 s after
 * which HarmonyOS kills a hidden input method that is still capturing.
 */
const DETACHED_CAPTURE_GRACE_MS = 5000;
const SUCCESS_VISIBLE_MS = 1200;
/** Level publish throttle, same value as Android (surface-runtime.md). */
const LEVEL_THROTTLE_MS = 50;

/** Capsule and notice copy: same sentences as Android strings.xml (values / zh-rCN / zh-rTW). */
const TEXT: Record<string, Record<string, string>> = {
  learn_one: {
    'en-US': '“{word}” added to dictionary',
    'zh-CN': '「{word}」已添加到词典',
    'zh-TW': '「{word}」已加入詞典',
  },
  learn_reading: {
    'en-US': 'New pronunciation for “{word}”',
    'zh-CN': '已为「{word}」记住新读法',
    'zh-TW': '已為「{word}」記住新讀法',
  },
  learn_many: {
    'en-US': 'Added {count} words to dictionary',
    'zh-CN': '已添加 {count} 个词到词典',
    'zh-TW': '已加入 {count} 個詞到詞典',
  },
  learn_changes: {
    'en-US': 'Updated {count} dictionary entries',
    'zh-CN': '已更新 {count} 个词条',
    'zh-TW': '已更新 {count} 個詞條',
  },
  learn_undo: { 'en-US': 'Undo', 'zh-CN': '撤销', 'zh-TW': '復原' },
  learn_all: { 'en-US': 'Undo all', 'zh-CN': '全部撤销', 'zh-TW': '全部復原' },
  learn_done: {
    'en-US': 'Dictionary change undone',
    'zh-CN': '已撤销词典更改',
    'zh-TW': '已復原詞典變更',
  },
  learn_failed: {
    'en-US': 'Could not undo. Check dictionary.',
    'zh-CN': '未能撤销，请到词典查看',
    'zh-TW': '未能復原，請到詞典查看',
  },

  capsuleIdle: { 'en-US': 'Tap to speak', 'zh-CN': '点击说话', 'zh-TW': '點擊開始說話' },
  connecting: { 'en-US': 'Preparing to record…', 'zh-CN': '准备录音…', 'zh-TW': '準備錄音中…' },
  tapToFinish: {
    'en-US': 'Tap again to finish',
    'zh-CN': '再次点击以完成',
    'zh-TW': '再次點擊以完成',
  },
  refining: { 'en-US': 'Refining…', 'zh-CN': '正在整理…', 'zh-TW': '正在整理…' },
  copyResult: { 'en-US': 'Copy', 'zh-CN': '复制', 'zh-TW': '複製' },
  copied: {
    'en-US': 'Not inserted · Copied',
    'zh-CN': '未写入，已复制',
    'zh-TW': '未寫入，已複製',
  },
  copyFailed: {
    'en-US': 'Not inserted · Copy failed',
    'zh-CN': '未写入，也没能复制',
    'zh-TW': '未寫入，也沒能複製',
  },
  unsupported: {
    'en-US': 'Not available on HarmonyOS yet',
    'zh-CN': '鸿蒙版暂未支持',
    'zh-TW': '鴻蒙版暫未支援',
  },
  rewriteRangeUnreadable: {
    'en-US': 'Couldn’t read the text here. Try again',
    'zh-CN': '读不到这里的文字，请重试',
    'zh-TW': '讀不到這裡的文字，請重試',
  },
  rewriteRangeEmpty: {
    'en-US': 'Nothing here to edit',
    'zh-CN': '这里没有可改写的文字',
    'zh-TW': '這裡沒有可改寫的文字',
  },
  addTranslationLanguages: {
    'en-US': 'Add translation languages in Pressay first',
    'zh-CN': '先在 Pressay 里添加翻译语言',
    'zh-TW': '先在 Pressay 裡加入翻譯語言',
  },
  commandListening: {
    'en-US': 'Say what you want · tap again to finish',
    'zh-CN': '说出要求 · 再次点击以完成',
    'zh-TW': '說出要求 · 再次點擊以完成',
  },
  // `{language}` is filled in by the surface with the same native language name as the picker pills.
  translationListening: {
    'en-US': 'Translating to {language} · tap again to finish',
    'zh-CN': '译为 {language} · 再次点击以完成',
    'zh-TW': '譯為 {language} · 再次點擊以完成',
  },
  selectionUnreadable: {
    'en-US': "This app won't share the selected text",
    'zh-CN': '这个应用不允许读取选中的文字',
    'zh-TW': '這個應用程式不允許讀取選取的文字',
  },
  recordingKept: {
    'en-US': ' · Recording saved in History',
    'zh-CN': '（录音已保存在历史记录）',
    'zh-TW': '（錄音已保存在歷史記錄）',
  },
  keptOriginal: {
    'en-US': 'Operation failed · original text kept',
    'zh-CN': '操作失败，已保留原文',
    'zh-TW': '操作失敗，已保留原文',
  },
  // Command failures by contract action: Android strings.xml error_* (PressayNativeStrings.forAction).
  commandFixInput: {
    'en-US': "Couldn't apply this instruction · try saying it differently",
    'zh-CN': '这条指令没能执行，请换个说法',
    'zh-TW': '這條指令沒能執行，請換個說法',
  },
  commandRetryLater: {
    'en-US': 'Service is busy · try again later',
    'zh-CN': '服务繁忙，请稍后重试',
    'zh-TW': '服務繁忙，請稍後重試',
  },
  commandGiveUp: {
    'en-US': "This action isn't available",
    'zh-CN': '无法执行此操作',
    'zh-TW': '無法執行此操作',
  },
  commandUpdateClient: {
    'en-US': 'Update Pressay to continue',
    'zh-CN': '请更新 Pressay',
    'zh-TW': '請更新 Pressay',
  },
  commandReportDefect: {
    'en-US': 'Something went wrong · update Pressay and try again',
    'zh-CN': '出了点问题，请更新 Pressay 后重试',
    'zh-TW': '出了點問題，請更新 Pressay 後重試',
  },
  commandRereadThenRetry: {
    'en-US': 'Content changed · try again',
    'zh-CN': '内容已更新，请重试',
    'zh-TW': '內容已更新，請重試',
  },
  commandRestartFlow: {
    'en-US': 'This flow has expired',
    'zh-CN': '流程已失效',
    'zh-TW': '流程已失效',
  },
  networkUnavailable: {
    'en-US': 'Check your network connection',
    'zh-CN': '网络不可用，请检查连接',
    'zh-TW': '網路不可用，請檢查連線',
  },
  // Quota and version notices: Android strings.xml quota_* / update_* / version_remind_later.
  quotaLow: { 'en-US': 'Quota running low', 'zh-CN': '额度快用完了', 'zh-TW': '額度快用完了' },
  quotaExhausted: { 'en-US': 'Quota used up', 'zh-CN': '额度用完了', 'zh-TW': '額度用完了' },
  // `{count}` is the number of words left.
  quotaWeekLow: {
    'en-US': '{count} words left this week',
    'zh-CN': '本周额度还剩 {count} 字',
    'zh-TW': '本週額度還剩 {count} 字',
  },
  quotaWeekLowOne: {
    'en-US': '{count} word left this week',
    'zh-CN': '本周额度还剩 {count} 字',
    'zh-TW': '本週額度還剩 {count} 字',
  },
  quotaLowSlow: {
    'en-US': 'Results may take longer once you use up your quota.',
    'zh-CN': '额度用完后，结果可能会慢一些。',
    'zh-TW': '額度用完後，結果可能會慢一些。',
  },
  backupTitle: {
    'en-US': 'Free quota used up',
    'zh-CN': '免费额度已用完',
    'zh-TW': '免費額度已用完',
  },
  asrRetry: { 'en-US': 'Retry', 'zh-CN': '重试', 'zh-TW': '重試' },
  asrCancel: { 'en-US': 'Cancel', 'zh-CN': '取消', 'zh-TW': '取消' },
  asrPending: { 'en-US': 'Recognition failed', 'zh-CN': '识别失败', 'zh-TW': '辨識失敗' },
  asrTransient: {
    'en-US': 'Recognition failed. Leaving discards the recording.',
    'zh-CN': '识别失败，离开后录音将丢弃',
    'zh-TW': '辨識失敗，離開後將捨棄錄音',
  },
  asrRunning: {
    'en-US': 'Recognizing again…',
    'zh-CN': '正在重新识别……',
    'zh-TW': '正在重新辨識……',
  },
  backupSlow: {
    'en-US': 'Taking longer than usual…',
    'zh-CN': '比平常花的时间更长……',
    'zh-TW': '比平常花的時間更長……',
  },
  check_translation: {
    'en-US': 'The original may be incomplete. Check the translation.',
    'zh-CN': '原文可能未识别完整，请核对译文。',
    'zh-TW': '原文可能未辨識完整，請核對譯文。',
  },
  check_raw: {
    'en-US': 'Formatting failed. Check for missing content.',
    'zh-CN': '未能完成整理，内容可能不完整，请核对。',
    'zh-TW': '未能完成整理，內容可能不完整，請核對。',
  },
  check_dictation: {
    'en-US': 'Check for missing content.',
    'zh-CN': '部分内容可能未识别完整，请核对。',
    'zh-TW': '部分內容可能未辨識完整，請核對。',
  },
  upgradePro: { 'en-US': 'Upgrade to Pro', 'zh-CN': '升级 Pro', 'zh-TW': '升級 Pro' },
  updateRequired: {
    'en-US': 'Update Pressay to continue',
    'zh-CN': '请更新 Pressay',
    'zh-TW': '請更新 Pressay',
  },
  updateRecommended: {
    'en-US': 'Update available',
    'zh-CN': '有新版本可更新',
    'zh-TW': '有新版本可更新',
  },
  updateAction: { 'en-US': 'Update', 'zh-CN': '前往更新', 'zh-TW': '前往更新' },
  remindLater: { 'en-US': 'Remind me later', 'zh-CN': '稍后提醒', 'zh-TW': '稍後提醒' },
  // Run preconditions with a way out (Android error_* plus action_open_app / hint_manual_open_app).
  fullExperience: {
    'en-US': 'Enable Full Experience Mode for Pressay to use voice input',
    'zh-CN': '请为 Pressay 开启完整体验模式以使用语音输入',
    'zh-TW': '請為 Pressay 開啟完整體驗模式以使用語音輸入',
  },
  microphonePermission: {
    'en-US': 'Microphone permission required',
    'zh-CN': '请先允许麦克风权限',
    'zh-TW': '請先允許麥克風權限',
  },
  sessionExpired: {
    'en-US': 'Session expired',
    'zh-CN': '登录状态已失效',
    'zh-TW': '登入狀態已失效',
  },
  consentRequired: {
    'en-US': 'Allow data sending in Pressay first',
    'zh-CN': '请先在 Pressay 里完成数据发送同意',
    'zh-TW': '請先在 Pressay 裡完成資料傳送同意',
  },
  openApp: { 'en-US': 'Open Pressay', 'zh-CN': '打开 Pressay', 'zh-TW': '開啟 Pressay' },
  openAppManually: {
    'en-US': 'Open Pressay from your Home Screen',
    'zh-CN': '请从主屏幕打开 Pressay',
    'zh-TW': '請從主畫面開啟 Pressay',
  },
  // Recording time limit (Android status_one_minute_remaining / status_auto_ending); `{seconds}` is filled in.
  durationGentle: {
    'en-US': 'Ending automatically in under a minute',
    'zh-CN': '将在一分钟内自动结束',
    'zh-TW': '將在一分鐘內自動結束',
  },
  durationUrgent: {
    'en-US': 'Ending automatically in {seconds}s',
    'zh-CN': '将在 {seconds} 秒后自动结束',
    'zh-TW': '將在 {seconds} 秒後自動結束',
  },
};

/** Website language prefix (JS `localizedWebUrl`): the pricing page sells Pro on HarmonyOS. */
const WEB_PREFIX: Record<string, string> = {
  'en-US': '/en',
  'zh-CN': '/zh-hans',
  'zh-TW': '/zh-hant',
};

/** Hold on the capsule or "Help me write" past this to show the hint or the translation picker (Android
 * `HOLD_HINT_MS`). */
const HOLD_HINT_MS = 400;

/**
 * A notice at the top of the keyboard. `version-*` notices stay until the policy changes (or "Remind me later");
 * file ASR lasts until idle; every other kind is read-once and goes after NOTICE_VISIBLE_MS. While a read-once notice shows, a version notice
 * waits underneath and comes back after it (Android `PressayNotificationScheduler`, reduced to these two layers).
 */
type NoticeKind =
  | 'learning'
  | 'delivery'
  | 'file-asr'
  | 'message'
  | 'quota'
  | 'version-required'
  | 'version-recommended';

interface Notice {
  remaining?: number;
  owner?: string;
  id: number;
  kind: NoticeKind;
  text: string;
  tone: 'info' | 'warning' | 'error';
  /** Button label, with what it does; checked against the host session that showed it. */
  action: string | null;
  perform: (() => void) | null;
}

/** How the run's text ended up (contract history `status`). */
type HistoryStatus = 'inserted' | 'copied' | 'closed' | 'failed';

interface HistoryRow {
  diagnostics?: ClientAsrDiagnostics | undefined;
  runId: string;
  /** Local safety recording of the run; the run id when none was kept. */
  recordingId?: string;
  status: HistoryStatus;
  text: string;
  appName: string | null;
  mode: RunMode;
  wordCount: number;
  detectedLanguage: string | null;
  durationMs: number;
  transcript: string;
  /** Command only: the selection frozen at the press and the spoken instruction. */
  original?: string;
  instruction?: string;
  /** Dictation / translation only: sealed context or null when none could be captured; absent for commands. */
  context?: Record<string, unknown> | null;
}

interface DeliveryIdentity {
  session?: ImeVoiceSession;
  ownerId: string;
  accessToken: string;
}

/**
 * The run being pressed or running: what history needs, frozen at the press. `eventTaken` makes sure a run yields
 * at most one run-terminal product event.
 */
interface ActiveRun extends DeliveryIdentity {
  readonly hostGeneration: number;
  session: ImeVoiceSession;
  appName: string | null;
  /** Sealed context, or null; undefined for command runs (no context field at all). */
  context: Record<string, unknown> | null | undefined;
  mode: RunMode;
  /** Local run UUID: the history id when the run never got a server run id, and the product event id. */
  localId: string;
  /** `/me` quota read when the run was confirmed, compared after delivery. */
  quotaBefore: Promise<QuotaSnapshot | null> | null;
  /** The run-terminal event target was already taken (sent or deliberately dropped). */
  eventTaken: boolean;
}

/**
 * Attribution of a run's terminal product event (Android `RunTerminalTarget`), fixed once the session has closed so
 * the ASR diagnostics are the frozen terminal snapshot.
 */
interface RunEventTarget {
  pressedAt: number;
  eventId: string;
  mode: RunMode;
  ownerId: string;
  serverRunId: string;
  diagnostics: ClientAsrDiagnostics;
  sent: boolean;
}

/** How often the keyboard re-reads the practice page flag while it is up inside Pressay. */
const COACH_POLL_MS = 1000;

/** Characters read on each side of the cursor for the dictation context (Android). */
const CONTEXT_SIDE_LIMIT = 1000;

/** Last `limit` UTF-16 units without starting inside a surrogate pair. */
function clipEnd(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let start = text.length - limit;
  const code = text.charCodeAt(start);
  if (code >= 0xdc00 && code <= 0xdfff) start += 1;
  return text.slice(start);
}

/** First `limit` UTF-16 units without ending inside a surrogate pair. */
function clipStart(text: string, limit: number): string {
  if (text.length <= limit) return text;
  let end = limit;
  const code = text.charCodeAt(end - 1);
  if (code >= 0xd800 && code <= 0xdbff) end -= 1;
  return text.slice(0, end);
}

interface TypingEntry {
  id: string;
  layout: string;
  locale: string;
}

export class ImeController implements KeyboardActions {
  readonly storage = new LocalStorage();
  private readonly ability = inputMethodEngine.getInputMethodAbility();
  private readonly delegate = inputMethodEngine.getKeyboardDelegate();
  private panel: inputMethodEngine.Panel | null = null;
  private client: inputMethodEngine.InputClient | null = null;
  private keyboard: inputMethodEngine.KeyboardController | null = null;
  private session: ImeVoiceSession | null = null;
  private readonly clientHeader: string;
  private readonly policy: ClientPolicy;
  private readonly recordings: RecordingStore;

  // Host session
  private hostGeneration = 0;
  private keyboardVisible = false;
  private secureInput = true;
  private enterKeyType: number = inputMethodEngine.ENTER_KEY_TYPE_UNSPECIFIED;
  private inputPattern: number = inputMethodEngine.PATTERN_TEXT;
  /** Bundle of the app being typed into (history `appName`); null when the system does not say. */
  private hostBundle: string | null = null;
  /** Account and retention the keyboard history last had the retention applied for, in this process. */
  private compactedOwner: string | null = null;

  // Keyboard roster (the main app writes device.json, read-only here; the selection goes to our own
  // keyboard.json)
  private enabledKeyboardIds: string[] = [VOICE];
  private typingKeyboards: TypingEntry[] = [];
  private selectedKeyboardId: string | null = null;
  private lastTypingKeyboardId: string | null = null;
  private keyboardHaptics = true;
  private voiceKeyHintSeen = false;

  // Dictation
  private voicePhase: VoicePhase = 'idle';
  private starting = false;
  /** Mode of the current (or last) run, frozen at the press. */
  private runMode: RunMode = 'dictation';
  private translationLanguage: string | null = null;
  /** Press in progress on the capsule or on "Help me write", before any run starts. */
  private pressing: 'capsule' | 'command' | null = null;
  private holdTimer: number | null = null;
  /** Capsule held past the threshold with translation targets: the surface shows the language picker. */
  private choosing = false;
  /** Held past the threshold without anything to pick: a one-line hint, then back to idle on release. */
  private hintText: string | null = null;
  /** "Help me write" held past the threshold: the surface shows the rewrite range picker. */
  private rewriteChoosing = false;
  /**
   * Material frozen for the command run: the selection when "Help me write" was pressed ('' when nothing was
   * selected), or the rewrite range released on in the picker (`frozenScope` names it; null for a selection).
   */
  private writingContext?: Record<string, string>;

  private readWritingContext(): Record<string, string> | undefined {
    const client = this.client;
    if (!client || this.secureInput) return undefined;
    const input: Record<string, string> = {};
    const { beforeMaxLength, afterMaxLength } = COMMAND_LIMITS;
    try {
      const before = client.getForwardSync(beforeMaxLength + 1);
      if (before) input.before = clipEnd(before, beforeMaxLength);
    } catch {
      /* The other side may still be readable. */
    }
    try {
      const after = client.getBackwardSync(afterMaxLength + 1);
      if (after) input.after = clipStart(after, afterMaxLength);
    } catch {
      /* A missing side is optional. */
    }
    return Object.keys(input).length ? input : undefined;
  }

  private frozenSelection = '';
  private rewriteAnchor: RewriteAnchor | null = null;
  private frozenScope: RewriteScope | null = null;
  /** Command run done listening, waiting for /api/v1/commands. */
  private rewriting = false;
  /** Host selection as the system last reported it (selectionChange); -1 while unknown. */
  /** Undo / redo of the latest dictation; cleared on any key, a new run, and a new host session. */
  private readonly dictationUndo = new DictationUndo();
  /** Dictionary usage lines of delivered runs; holds the IDs already counted so a run counts once. */
  private readonly dictionaryUsage = new DictionaryUsage();
  private selectionBegin = -1;
  private selectionEnd = -1;
  private succeededShowing = false;
  private succeededTimer: number | null = null;
  /** Time-limit line shown instead of the listening copy near the end of a recording; null otherwise. */
  private durationWarning: string | null = null;
  private lastLevelAt = 0;

  // Notices
  private notice: Notice | null = null;
  private noticeSeq = 0;
  private learningSession = 0;
  private waitingLearning: Notice[] = [];
  private learningUntil = 0;
  private noticeTimer: number | null = null;

  private surfaceReady_ = false;
  /** System light / dark mode, kept current by watchColorMode(). */
  private colorMode: number = ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
  private environmentCallbackId: number | null = null;

  constructor(
    private readonly context: InputMethodExtensionContext,
    private readonly store: PressayStore,
    private readonly rn: KeyboardRuntime | null = null,
  ) {
    hilog.info(
      0x5052,
      'PressayIme',
      'store root=%{public}s auth=%{public}s',
      store.root,
      String(store.authSnapshot().ownerId !== null),
    );
    this.clientHeader = CLIENT_HEADER;
    this.policy = new ClientPolicy(store);
    this.recordings = new RecordingStore(store);
    if (rn) {
      const core = rn.getRNOHCoreContext();
      this.storage.setOrCreate('RNOHCoreContext', core);
      // RNApp / RNSurface read the global AppStorage via @StorageLink; putting it only in LocalStorage makes
      // RNApp.init get undefined, throw, and leave the panel blank.
      AppStorage.setOrCreate('RNOHCoreContext', core);
    }
    keyboardBridge.actions = this;
    this.store.onSessionInvalidated = () => {
      this.clearAllNotices();
      this.warmAccount = null;
      this.clearDetachedStop();
      this.detachedSession = null;
      this.pendingCapture = null;
      this.run = null;
      this.session?.cancel();
      this.detachRewrite(true);
      this.resetPress();
      this.dictationUndo.clear();
      this.endObservation();
      this.publishModel();
    };
    this.colorMode = context.config.colorMode ?? ConfigurationConstant.ColorMode.COLOR_MODE_NOT_SET;
    this.watchColorMode();
    this.reloadKeyboardRoster();
    this.storage.setOrCreate('keyboard.initialModel', JSON.stringify(this.buildModel()));
  }

  /** inputStart / inputStop are subscribed by PressayInputMethod synchronously in onCreate (the system fires the
   * first inputStart right after binding, before the async data group lookup finishes) and forwarded here. */
  async create(): Promise<void> {
    this.delegate.on('selectionChange', this.handleSelectionChange);
    this.ability.on('securityModeChange', (mode) => {
      this.applyKeyboardAccess(mode === inputMethodEngine.SecurityMode.FULL);
      if (this.keyboardVisible) this.publishModel();
    });
    this.ability.on('keyboardShow', () => {
      // Reopening the same field may skip inputStart after a settings change.
      if (!this.keyboardVisible) this.reloadKeyboardRoster();
      this.keyboardVisible = true;
      this.reattachRun();
      void this.panel?.show();
      this.refreshCoach();
      this.reflectVersionPolicy();
      this.publishModel();
    });
    this.ability.on('keyboardHide', () => {
      this.keyboardVisible = false;
      this.clearAllNotices();
      this.warmAccount = null;
      this.stopCoachPolling();
      this.coach = null;
      this.endObservation();
      this.detachOrCancelRun();
      // A keyboardShow without inputStart must not revive pending editor callbacks.
      if (!this.detachedSession) this.hostGeneration += 1;
      this.detachRewrite(false);
      // A press never reaches its release once the panel is gone: drop the picker / hint state with it.
      this.resetPress();
    });
    const panel = await this.ability.createPanel(this.context, {
      type: inputMethodEngine.PanelType.SOFT_KEYBOARD,
      flag: inputMethodEngine.PanelFlag.FLG_FIXED,
    });
    if (this.destroyed) {
      // destroy() ran while the panel was being created: nothing would ever release this one.
      void this.ability.destroyPanel(panel);
      return;
    }
    this.panel = panel;
    const screen = display.getDefaultDisplaySync();
    const height = Math.round(this.keyboardHeightVp() * screen.densityPixels);
    await panel.resize(screen.width, height);
    this.rn?.onWindowSizeChange({ width: screen.width, height });
    await panel.setUiContent('ime/KeyboardSurface', this.storage);
  }

  private destroyed = false;

  destroy(): void {
    this.destroyed = true;
    this.clearAllNotices();
    this.clearDetachedStop();
    this.stopCoachPolling();
    this.endObservation();
    if (this.environmentCallbackId !== null) {
      try {
        this.context.getApplicationContext().off('environment', this.environmentCallbackId);
      } catch {
        /* already gone with the process */
      }
      this.environmentCallbackId = null;
    }
    const session = this.session;
    if (session) {
      session.cancel();
      // A run that already ended has its event taken; only one still in flight reports run_cancelled.
      this.reportCancelled(session);
    }
    this.detachRewrite(true);
    this.store.onSessionInvalidated = null;
    if (keyboardBridge.actions === this) keyboardBridge.actions = null;
    this.delegate.off('selectionChange', this.handleSelectionChange);
    this.clearHold();
    this.ability.off('securityModeChange');
    this.ability.off('keyboardShow');
    this.ability.off('keyboardHide');
    if (this.panel) void this.ability.destroyPanel(this.panel);
    this.panel = null;
  }

  // MARK: Host session

  private warmAccount: {
    token: string;
    owner: string;
    until: number;
    result: Promise<QuotaSnapshot | null>;
  } | null = null;

  private warmForKeyboard(): void {
    if (this.secureInput || this.policy.blocked() || this.runActive() || this.runBlocker()) {
      this.warmAccount = null;
      return;
    }
    const { accessToken: token, ownerId: owner } = this.store.authSnapshot();
    if (!token || !owner || !this.store.hasDataSendingConsent(owner)) return;
    const now = Date.now();
    const previous = this.warmAccount;
    if (previous && previous.token === token && previous.owner === owner && previous.until > now)
      return;
    const result = requestQuotaSnapshot(this.store, token, this.clientHeader);
    const slot = { token, owner, until: now + SPEECH_TICKET.accountWarmMs, result };
    this.warmAccount = slot;
    void result
      .then(async (snapshot) => {
        if (this.warmAccount !== slot) return;
        if (!snapshot) {
          this.warmAccount = null;
          return;
        }
        if (
          !snapshot.realtime ||
          snapshot.level === 'exhausted' ||
          this.policy.blocked() ||
          !this.keyboardVisible ||
          this.secureInput ||
          Date.now() >= slot.until ||
          this.store.authSnapshot().accessToken !== token ||
          !this.store.hasDataSendingConsent(owner)
        )
          return;
        const preference = this.store.preferences(owner).speechProvider;
        await prepareGrant(
          this.store,
          token,
          this.clientHeader,
          typeof preference === 'string' ? preference : 'auto',
        );
      })
      .catch(() => undefined);
  }

  onInputStart(
    keyboard: inputMethodEngine.KeyboardController,
    client: inputMethodEngine.InputClient,
  ): void {
    this.keyboard = keyboard;
    this.client = client;
    this.selectionBegin = -1;
    this.selectionEnd = -1;
    // Another field (or the keyboard shown again): the latest dictation is not undoable here.
    this.dictationUndo.clear();
    this.hostGeneration += 1;
    this.keyboardVisible = true;
    this.clearAllNotices();
    try {
      const attribute = client.getEditorAttributeSync();
      this.enterKeyType = attribute.enterKeyType;
      this.inputPattern = Number.isInteger(attribute.inputPattern)
        ? attribute.inputPattern
        : inputMethodEngine.PATTERN_PASSWORD;
      this.hostBundle = attribute.bundleName ? attribute.bundleName : null;
      hilog.info(
        0x5052,
        'PressayIme',
        'input start: pattern=%{public}d enterKey=%{public}d host=%{public}s',
        attribute.inputPattern,
        attribute.enterKeyType,
        this.hostBundle ?? '',
      );
    } catch {
      this.enterKeyType = inputMethodEngine.ENTER_KEY_TYPE_UNSPECIFIED;
      // An unreadable editor cannot authorize voice capture or access to surrounding text.
      this.inputPattern = inputMethodEngine.PATTERN_PASSWORD;
      this.hostBundle = null;
    }
    this.compactHistoryOnce();
    this.secureInput =
      typeof this.inputPattern !== 'number' ||
      this.inputPattern === inputMethodEngine.PATTERN_PASSWORD ||
      this.inputPattern === inputMethodEngine.PATTERN_PASSWORD_NUMBER ||
      this.inputPattern === inputMethodEngine.PATTERN_PASSWORD_SCREEN_LOCK ||
      this.inputPattern === inputMethodEngine.PATTERN_NEW_PASSWORD;
    // Settle the previous field only after checking whether this editor permits learning.
    this.endObservation();
    // Secure-input context (security.md): an in-flight run is discarded locally, with no requests and nothing
    // inserted into the host.
    if (this.secureInput) {
      if (this.session && this.session === this.pendingCapture) {
        // An unconfirmed press never opened the microphone: drop it, nothing to seal.
        this.discardPrepared();
        this.resetPress();
        this.clearFrozenMaterial();
      }
      // Sever the run before cancellation so late callbacks cannot land in the next field.
      this.clearDetachedStop();
      this.detachedSession = null;
      this.run = null;
      this.session?.cancel(true);
      this.detachRewrite(true);
    } else {
      // inputStart may replace the field without an intervening inputStop.
      if (this.run && !this.detachedSession) this.detachOrCancelRun();
      if (this.rewriting) this.detachRewrite(false);
      this.reattachRun();
    }
    // Re-read the main app's files on every appearance; the new generation is sent to the surface together with
    // the initial capitalization, and the surface drops stale composition based on the generation.
    this.reloadKeyboardRoster();
    this.coach = null;
    this.refreshCoach();
    // After secureInput is known: a secure field shows no version notice (Android).
    this.reflectVersionPolicy();
    this.publishModel();
    this.warmForKeyboard();
  }

  handleInputStop(): void {
    this.keyboardVisible = false;
    this.clearAllNotices();
    this.warmAccount = null;
    this.stopCoachPolling();
    this.coach = null;
    this.endObservation();
    this.detachOrCancelRun();
    this.detachRewrite(false);
    this.resetPress();
    this.client = null;
    this.keyboard = null;
  }

  /**
   * Leaving the editor cancels ordinary runs. A purchase or microphone handover can keep a
   * confirmed capture detached, but a new input session cannot take ownership of its result.
   *
   * HarmonyOS suspends the input method process once its panel is hidden and kills it if it is still capturing
   * (`ILLEGAL_AUDIO_CAPTURER_BY_SUSPEND`, observed 9 s after the hide on HarmonyOS 6.1), and a continuous
   * AUDIO_RECORDING task is only available to a UIAbility. So a confirmed run hands the microphone to the main app
   * (`ImeVoiceSession.useHostCapture`); its continuous task also keeps this process (same uid) from being
   * suspended, so the detached run records on like Android's. Only when that handover did not happen does the
   * detached run keep listening for DETACHED_CAPTURE_GRACE_MS on its own microphone and then stop normally, so it
   * refines and lands instead of dying with the process.
   */
  private purchasingSession: ImeVoiceSession | null = null;
  private detachedSession: ImeVoiceSession | null = null;
  private detachedStopTimer: number | null = null;

  private clearDetachedStop(): void {
    if (this.detachedStopTimer !== null) clearTimeout(this.detachedStopTimer);
    this.detachedStopTimer = null;
  }

  private detachOrCancelRun(): void {
    const session = this.session;
    // A press still held when the keyboard leaves never started a capture: drop it, nothing to cancel.
    if (session && session === this.pendingCapture) {
      this.discardPrepared();
      this.resetPress();
      this.clearFrozenMaterial();
      return;
    }
    if (!session || !session.running) return;
    const run = this.run;
    if (
      (this.purchasingSession === session || session.transferringCapture) &&
      session.isConfirmed &&
      !this.secureInput &&
      run?.session === session &&
      run.mode !== 'command'
    ) {
      if (this.detachedSession !== session) {
        hilog.info(0x5052, 'PressayIme', 'run detached: keyboard hidden, recording continues');
        this.clearDetachedStop();
        // The grace applies only while the input method's own microphone runs; it is checked again when it
        // expires, since the main app may take over just after the hide (the handover briefly hides the keyboard).
        this.detachedStopTimer = setTimeout(() => {
          this.detachedStopTimer = null;
          if (this.detachedSession !== session || !session.running) return;
          if (session.hostCaptureActive) return;
          hilog.info(0x5052, 'PressayIme', 'run detached too long: stopping before suspension');
          void session.stop();
        }, DETACHED_CAPTURE_GRACE_MS);
      }
      this.detachedSession = session;
      return;
    }
    session.cancel();
    this.reportCancelled(session);
    if (this.run?.session === session) this.run = null;
  }

  /** Only the original input session can reattach after a capture handover. */
  private reattachRun(): void {
    const session = this.detachedSession;
    if (!session || this.secureInput || this.purchasingSession === session) return;
    if (this.session === session && session.running) {
      if (!this.run || this.run.session !== session || !this.canDeliver(this.run)) {
        this.clearDetachedStop();
        this.detachedSession = null;
        this.run = null;
        session.cancel();
        this.clearFrozenMaterial();
        return;
      }
      // A handover can keep the capture alive, but cannot redirect it to a new field.
      if (this.run.hostGeneration !== this.hostGeneration) return;
      hilog.info(0x5052, 'PressayIme', 'run reattached');
      this.clearDetachedStop();
      this.detachedSession = null;
    }
  }

  // MARK: Keyboard roster (manage.md, switching.md)

  private reloadKeyboardRoster(): void {
    let device: Record<string, unknown> = {};
    try {
      device = JSON.parse(this.store.readText(this.store.deviceFile) ?? '{}') as Record<
        string,
        unknown
      >;
    } catch {
      device = {};
    }
    this.keyboardHaptics = device.keyboardHaptics !== false;
    const list = Array.isArray(device.keyboards)
      ? (device.keyboards as Record<string, unknown>[])
      : [];
    const ids: string[] = [];
    const typing: TypingEntry[] = [];
    for (const item of list) {
      if (item === null || typeof item !== 'object') continue;
      const raw = String(item.id ?? '');
      let id: string | null = null;
      if (item.type === 'voice' && (raw === VOICE || LEGACY_VOICE_IDS.includes(raw))) id = VOICE;
      if (item.type === 'ime' && KNOWN_TYPING_IDS.has(raw)) {
        id = raw;
        typing.push({
          id: raw,
          layout: String(item.layout ?? ''),
          locale: String(item.locale ?? ''),
        });
      }
      if (id !== null && !ids.includes(id)) ids.push(id);
    }
    this.enabledKeyboardIds = ids.length > 0 ? ids : [VOICE];
    this.typingKeyboards = typing.filter((entry) => this.enabledKeyboardIds.includes(entry.id));
    const keyboardFile = this.readKeyboardFile();
    this.voiceKeyHintSeen = keyboardFile.voiceKeyHintSeen === true;
    const stored =
      typeof keyboardFile.selectedKeyboardId === 'string' && keyboardFile.selectedKeyboardId
        ? keyboardFile.selectedKeyboardId
        : null;
    const migrated = stored !== null && LEGACY_VOICE_IDS.includes(stored) ? VOICE : stored;
    // inputStart and a fresh keyboardShow begin on voice. Keep the typing preference for secure fields.
    this.selectedKeyboardId = this.enabledKeyboardIds.includes(VOICE) ? VOICE : migrated;
    if (migrated !== null && migrated !== VOICE) this.lastTypingKeyboardId = migrated;
    let full = false;
    try {
      full = this.ability.getSecurityMode() === inputMethodEngine.SecurityMode.FULL;
    } catch {
      // Unknown access leaves the typing surface usable.
    }
    this.applyKeyboardAccess(full);
  }

  private activeKeyboardId(): string {
    const selected = this.selectedKeyboardId;
    return selected !== null && this.enabledKeyboardIds.includes(selected)
      ? selected
      : (this.enabledKeyboardIds[0] ?? VOICE);
  }

  /** The voice pane is unavailable in a secure-input context: fall back to the typing pane without rewriting
   * the persisted selection. */
  private activeVoicePaneId(): string | null {
    if (this.secureInput || (!this.fullExperience && this.typingKeyboards.length === 0))
      return null;
    const active = this.activeKeyboardId();
    return active === VOICE ? active : null;
  }

  private selectedTypingKeyboard(): TypingEntry | null {
    const active = this.activeKeyboardId();
    const preferred = active === VOICE ? this.lastTypingKeyboardId : active;
    return (
      this.typingKeyboards.find((entry) => entry.id === preferred) ??
      this.typingKeyboards[0] ??
      null
    );
  }

  private readKeyboardFile(): Record<string, unknown> {
    try {
      const value: unknown = JSON.parse(this.store.readText(this.store.keyboardFile) ?? '{}');
      return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }

  private writeKeyboardFile(patch: Record<string, unknown>): void {
    const next: Record<string, unknown> = this.readKeyboardFile();
    Object.keys(patch).forEach((key) => {
      next[key] = patch[key];
    });
    this.store.writeAtomic(this.store.keyboardFile, JSON.stringify(next));
  }

  // MARK: Model (src/keyboard/model.ts `KeyboardModel`; fields match Android `buildModel` in name and meaning)

  private keyboardHeightVp(): number {
    const screen = display.getDefaultDisplaySync();
    return screen.width > screen.height
      ? KEYBOARD_HEIGHT_LANDSCAPE_VP
      : KEYBOARD_HEIGHT_PORTRAIT_VP;
  }

  private locale(): string {
    return this.store.displayLocale(i18n.System.getSystemLocale());
  }

  private tr(key: string): string {
    const table = TEXT[key];
    return table[this.locale()] ?? table['en-US'];
  }

  private typingGlyph(entry: TypingEntry | undefined): string {
    if (!entry) return 'EN';
    if (entry.layout.startsWith('pinyin')) return '拼';
    return entry.locale.substring(0, 2).toUpperCase();
  }

  /** `return` has only eight possible values (keys.md); reads the editor attributes, never the host's text. */
  private returnKeyType(): string {
    switch (this.enterKeyType) {
      case inputMethodEngine.ENTER_KEY_TYPE_GO:
        return 'go';
      case inputMethodEngine.ENTER_KEY_TYPE_NEXT:
        return 'next';
      case inputMethodEngine.ENTER_KEY_TYPE_SEARCH:
        return 'search';
      case inputMethodEngine.ENTER_KEY_TYPE_SEND:
        return 'send';
      case inputMethodEngine.ENTER_KEY_TYPE_DONE:
        return 'done';
      default:
        return 'return';
    }
  }

  /** Initial capitalization (keys.md, `initialShift`). HarmonyOS has no "capitalize sentences" flag (Android
   * CAP_SENTENCES): email, URL, number, password and similar fields start lowercase, and so do fields with a
   * Search / Go return key; plain text, `PATTERN_NULL` (Notes body) and unknown patterns start shifted. */
  private autoShift(layout: string): string {
    return initialShift({
      qwerty: layout === LAYOUT_QWERTY,
      inputPattern: this.inputPattern,
      queryReturnKey:
        this.enterKeyType === inputMethodEngine.ENTER_KEY_TYPE_SEARCH ||
        this.enterKeyType === inputMethodEngine.ENTER_KEY_TYPE_GO,
      lowercasePatterns: LOWERCASE_PATTERNS,
    });
  }

  private darkChrome(): boolean {
    return this.colorMode === ConfigurationConstant.ColorMode.COLOR_MODE_DARK;
  }

  /**
   * The extension's `context.config` is a snapshot from when the input method process started: switching the
   * system to dark mode later left the keyboard light. Follow the system through the application's environment
   * callback instead.
   */
  private watchColorMode(): void {
    try {
      const application = this.context.getApplicationContext();
      this.environmentCallbackId = application.on('environment', {
        onConfigurationUpdated: (config) => {
          if (config.colorMode === undefined || config.colorMode === this.colorMode) return;
          this.colorMode = config.colorMode;
          this.publishModel();
        },
        onMemoryLevel: () => {},
      });
    } catch (error) {
      hilog.warn(0x5052, 'PressayIme', 'environment watch failed: %{public}s', String(error));
    }
  }

  private translationLanguages(): string[] {
    if (this.secureInput) return [];
    const saved = this.store.preferences(this.store.authSnapshot().ownerId).translationLanguages;
    if (!Array.isArray(saved)) return [];
    return (saved as unknown[])
      .filter((code): code is string => typeof code === 'string' && code.length > 0)
      .slice(0, 3);
  }

  // The session closes before command rewriting, editor insertion and clipboard fallback.
  // Keep one deadline in the IME across all of those asynchronous handoffs.
  private deliveryWait: ActiveRun | null = null;
  private deliveryTimer: number | null = null;

  private startDeliveryWait(run: ActiveRun): void {
    if (this.deliveryWait === run) return;
    this.endDeliveryWait();
    this.deliveryWait = run;
    this.deliveryTimer = setTimeout(() => {
      if (this.deliveryWait !== run) return;
      this.deliveryTimer = null;
      if (!this.ownsEditor(run) || !this.canDeliver(run)) return;
      const quota = run.session.usedQuotaBackup;
      const slow = this.tr('backupSlow');
      this.showNotice(
        quota ? `${this.tr('backupTitle')}\n${slow}` : slow,
        quota ? 'warning' : 'info',
        'file-asr',
        quota ? this.upgradeAction() : null,
      );
    }, SPEECH_FALLBACK.waitNoticeMs);
  }

  private endDeliveryWait(session?: ImeVoiceSession): void {
    if (!this.deliveryWait || (session && this.deliveryWait.session !== session)) return;
    if (this.deliveryTimer !== null) clearTimeout(this.deliveryTimer);
    this.deliveryTimer = null;
    this.deliveryWait = null;
    if (this.notice?.kind === 'file-asr') this.clearNotice();
  }

  private runActive(): boolean {
    return this.starting || this.rewriting || this.voicePhase !== 'idle';
  }

  /** Capsule presentation (voice-keyboard.md, six states): the state machine and copy decisions live in native
   * code; the model only carries "what to draw". */
  private voicePresentation(): Record<string, unknown> {
    let state = 'idle';
    let text = this.tr('capsuleIdle');
    let showMic = false;
    let translationLanguage: string | null = null;
    if (this.voicePhase === 'refining' || this.rewriting) {
      // One line for every mode: a command's rewrite and a dictation's polish both read "refining".
      state = 'refining';
      text = this.tr('refining');
    } else if (this.voicePhase === 'listening') {
      // Stop discipline is always "tap again to stop" (phases.md); the line names the mode.
      state = 'listening';
      if (this.runMode === 'command') {
        // With material the edit layout titles the prompt itself ("Speak to edit"): this line only says how to stop.
        text = this.frozenSelection ? this.tr('tapToFinish') : this.tr('commandListening');
      } else if (this.runMode === 'translation') {
        text = this.tr('translationListening');
        translationLanguage = this.translationLanguage;
      } else {
        text = this.tr('tapToFinish');
      }
      // Near the time limit the line says when the run ends instead (Android `voiceWarning ?: ...`).
      if (this.durationWarning !== null) {
        text = this.durationWarning;
        translationLanguage = null;
      }
    } else if (this.starting) {
      state = 'connecting';
      text = this.tr('connecting');
    } else if (this.choosing || this.rewriteChoosing) {
      // No run yet: no waveform and no abort ×; the surface draws the picker (translation targets from
      // `translationLanguages`, or the rewrite ranges when `picker` is 'rewrite').
      state = 'choosing';
      showMic = true;
    } else if (this.hintText !== null) {
      state = 'hinting';
      text = this.hintText;
      showMic = true;
    } else if (this.pressing !== null) {
      state = 'arming';
      showMic = true;
    } else if (this.succeededShowing) {
      state = 'success';
      showMic = true;
    } else {
      showMic = true;
    }
    const presentation: Record<string, unknown> = {
      state,
      text,
      contentTone: 'onOverlay',
      showMic,
      micFilled: true,
      waving: this.voicePhase === 'listening' || this.starting,
      runActive: this.runActive() && !this.secureInput && this.activeVoicePaneId() !== null,
      translationLanguage,
    };
    if (state === 'choosing' && this.rewriteChoosing) presentation.picker = 'rewrite';
    // Edit layout (Android `editPreview`): the command run previews the material it rewrites while it connects and listens.
    if (
      (state === 'listening' || state === 'connecting') &&
      this.runMode === 'command' &&
      this.frozenSelection
    ) {
      presentation.editPreview = rewritePreview(this.frozenSelection);
    }
    return presentation;
  }

  private fullExperience = false;
  private tutorialEligible = false;

  private get tutorialFile(): string {
    return `${this.context.filesDir}/keyboard-switch-tutorial-seen`;
  }

  private applyKeyboardAccess(full: boolean): void {
    this.fullExperience = full;
    this.tutorialEligible = full && this.store.readText(this.tutorialFile) !== '1';
    if (!full) {
      this.warmAccount = null;
      // Leave the user's persisted selection intact while speech is unavailable.
      this.selectedKeyboardId = this.selectedTypingKeyboard()?.id ?? null;
    }
  }

  markSwitchTutorialSeen(): void {
    this.tutorialEligible = false;
    this.store.writeAtomic(this.tutorialFile, '1');
    this.publishModel();
  }

  private buildModel(): Record<string, unknown> {
    const typing = this.selectedTypingKeyboard();
    const layout = typing?.layout.startsWith('pinyin') ? LAYOUT_PINYIN : LAYOUT_QWERTY;
    const current = this.notice;
    return {
      platform: 'android',
      height: this.keyboardHeightVp(),
      appearance: this.darkChrome() ? 'dark' : 'light',
      locale: this.locale(),
      hostGeneration: this.hostGeneration,
      keyboards: this.enabledKeyboardIds.map((id) => ({
        id,
        kind: id === VOICE ? 'voice' : 'ime',
        glyph:
          id === VOICE
            ? ''
            : this.typingGlyph(this.typingKeyboards.find((entry) => entry.id === id)),
      })),
      selectedId: this.activeKeyboardId(),
      face: this.activeVoicePaneId() !== null ? 'voice' : 'typing',
      typing: {
        id: typing?.id ?? FALLBACK_TYPING_ID,
        layout,
        schema: layout === LAYOUT_PINYIN ? IME_SCHEMA : null,
      },
      secureInput: this.secureInput,
      // Like Android, switching goes through the system entry point; the keyboard draws no globe key
      // (switching.md).
      needsGlobe: false,
      returnKey: this.returnKeyType(),
      autoShift: this.autoShift(layout),
      numericField:
        this.inputPattern === inputMethodEngine.PATTERN_NUMBER ||
        this.inputPattern === inputMethodEngine.PATTERN_PHONE ||
        this.inputPattern === inputMethodEngine.PATTERN_NUMBER_DECIMAL ||
        this.inputPattern === inputMethodEngine.PATTERN_PASSWORD_NUMBER ||
        this.inputPattern === inputMethodEngine.PATTERN_ONE_TIME_CODE,
      coach: this.coach,
      switchTutorial:
        this.tutorialEligible &&
        !this.secureInput &&
        !this.runActive() &&
        !this.coach &&
        this.enabledKeyboardIds.length >= 2,
      voiceHintPending: !this.secureInput && !this.voiceKeyHintSeen,
      voice: this.voicePresentation(),
      voiceEdit: this.dictationUndo.edit,
      translationLanguages: this.translationLanguages(),
      notice:
        current === null
          ? null
          : {
              id: current.id,
              text: current.text,
              action: current.action,
              dismissLabel: current.kind === 'version-recommended' ? this.tr('remindLater') : null,
              tone: current.tone,
              icon: current.tone === 'info' ? 'none' : 'alert',
            },
    };
  }

  private publishModel(): void {
    const json = JSON.stringify(this.buildModel());
    this.storage.set('keyboard.initialModel', json);
    if (this.surfaceReady_) keyboardBridge.emit(MODEL_EVENT, { json });
  }

  // MARK: Notices (feedback.md: dismissed after 5 seconds, and only within the host session that showed it)

  private showNotice(
    text: string,
    tone: 'info' | 'warning' | 'error' = 'error',
    kind: NoticeKind = 'message',
    action: { label: string; perform: () => void } | null = null,
    duration = NOTICE_VISIBLE_MS,
  ): void {
    this.noticeSeq += 1;
    const id = this.noticeSeq;
    const generation = this.hostGeneration;
    const notice: Notice = {
      id,
      kind,
      text,
      tone,
      action: action?.label ?? null,
      // A click from an older host session (or after the panel went away) does nothing.
      perform: action
        ? () => {
            if (this.keyboardVisible && generation === this.hostGeneration) action.perform();
          }
        : null,
    };
    if (kind === 'learning') {
      notice.remaining = duration;
      notice.owner = this.store.authSnapshot().ownerId ?? undefined;
      if (this.notice && action) {
        this.waitingLearning.push(notice);
        return;
      }
    } else if (this.notice?.kind === 'learning') {
      if (this.noticeTimer !== null)
        this.notice.remaining = Math.max(1, this.learningUntil - Date.now());
      this.waitingLearning.unshift(this.notice);
      this.notice = null;
      if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    }
    if (kind === 'version-required' || kind === 'version-recommended') {
      this.versionNotice = notice;
      // A read-once notice on screen keeps its place; the version notice shows when it goes.
      if (
        this.notice !== null &&
        this.notice.kind !== 'version-required' &&
        this.notice.kind !== 'version-recommended'
      )
        return;
      this.notice = notice;
    } else {
      this.notice = notice;
      if (kind === 'file-asr') {
        if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
        this.noticeTimer = null;
      } else this.armNoticeTimer(id);
    }
    this.publishModel();
  }

  private armNoticeTimer(id: number): void {
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    const duration = this.notice?.remaining ?? NOTICE_VISIBLE_MS;
    this.learningUntil = Date.now() + duration;
    this.noticeTimer = setTimeout(() => {
      if (this.notice?.id === id) this.clearNotice();
    }, duration);
  }

  /** Drop the read-once notice; a waiting version notice takes its place. */
  private clearNotice(): void {
    if (this.noticeTimer !== null) clearTimeout(this.noticeTimer);
    this.noticeTimer = null;
    this.waitingLearning = this.waitingLearning.filter(
      (item) => item.owner === this.store.authSnapshot().ownerId,
    );
    const next = this.versionNotice ?? this.waitingLearning.shift() ?? null;
    if (this.notice === next) return;
    this.notice = next;
    if (next?.kind === 'learning') this.armNoticeTimer(next.id);
    this.publishModel();
  }

  /** Drop everything, the version notice included (new host session, sign-out); reflectVersionPolicy() brings
   * a still-current version notice back. */
  private clearAllNotices(): void {
    this.endDeliveryWait();
    this.succeededShowing = false;
    if (this.succeededTimer !== null) clearTimeout(this.succeededTimer);
    this.succeededTimer = null;
    this.learningSession += 1;
    this.waitingLearning = [];
    this.versionNotice = null;
    this.clearNotice();
  }

  // MARK: Version policy (Android `reflectVersionPolicy` / `showVersionNotice`)

  private versionNotice: Notice | null = null;

  /** Show, keep or drop the version notice to match the shared ruling. */
  private reflectVersionPolicy(): void {
    if (!this.keyboardVisible || this.destroyed || this.secureInput) return;
    const desired: NoticeKind | null = this.policy.blocked()
      ? 'version-required'
      : this.policy.recommended()
        ? 'version-recommended'
        : null;
    const previous = this.versionNotice?.kind ?? null;
    if (previous === desired) return;
    if (desired !== null) {
      this.showVersionNotice(desired === 'version-required');
    } else {
      const visible = this.notice === this.versionNotice;
      this.versionNotice = null;
      if (visible) {
        this.clearNotice();
      }
    }
  }

  private showVersionNotice(blocked: boolean): void {
    if (blocked && this.runActive()) this.abortRun();
    this.showNotice(
      this.tr(blocked ? 'updateRequired' : 'updateRecommended'),
      blocked ? 'error' : 'info',
      blocked ? 'version-required' : 'version-recommended',
      { label: this.tr('updateAction'), perform: () => this.openWeb(CLIENT_DOWNLOAD_URL) },
    );
  }

  /** Refresh the ruling in the background, then reflect it (Android `PressayVersionPolicy.check`). */
  private checkVersionPolicy(reason: PolicyReason): void {
    void this.policy.check(reason).then(() => this.reflectVersionPolicy());
  }

  // MARK: Quota (Android `showQuotaNotice` / `onSpeechFallback`)

  private showQuotaNotice(notice: QuotaNotice): void {
    const exhausted = notice.level === 'exhausted';
    const remaining = notice.remaining;
    const text =
      remaining !== null
        ? `${this.tr(remaining === 1 ? 'quotaWeekLowOne' : 'quotaWeekLow').replace(
            '{count}',
            new Intl.NumberFormat(this.locale()).format(remaining),
          )}\n${this.tr('quotaLowSlow')}`
        : this.tr(exhausted ? 'quotaExhausted' : 'quotaLow');
    this.showNotice(text, exhausted ? 'warning' : 'info', 'quota', this.upgradeAction());
  }

  /**
   * After a run delivered, read `/me` again and compare with the level noted at confirm
   * (`scheduleQuotaNoticeAfterDelivery`). Shown only in the same host session, keyboard up, nothing running.
   */
  private scheduleQuotaNotice(
    ownerId: string | null,
    before: Promise<QuotaSnapshot | null> | null,
  ): void {
    const token = this.store.authSnapshot().accessToken;
    if (!ownerId || !before || !token) return;
    const generation = this.hostGeneration;
    void Promise.all([before, requestQuotaSnapshot(this.store, token, this.clientHeader)]).then(
      ([previous, current]) => {
        if (this.store.authSnapshot().ownerId !== ownerId) return;
        let acknowledgment: Record<string, unknown> | null = null;
        try {
          const device = JSON.parse(this.store.readText(this.store.deviceFile) ?? '{}') as Record<
            string,
            unknown
          >;
          const value = device.quotaNoticeAcknowledgment;
          acknowledgment =
            value && typeof value === 'object' ? (value as Record<string, unknown>) : null;
        } catch {
          acknowledgment = null;
        }
        const notice = quotaNoticeAfterDelivery(previous, current, ownerId, acknowledgment);
        if (
          !notice ||
          !this.keyboardVisible ||
          generation !== this.hostGeneration ||
          this.secureInput ||
          this.session?.running ||
          this.rewriting
        )
          return;
        this.showQuotaNotice(notice);
      },
    );
  }

  private upgradeAction(): { label: string; perform: () => void } {
    return {
      label: this.tr('upgradePro'),
      perform: () => {
        const session = this.session;
        this.purchasingSession = session;
        this.openWeb(this.pricingUrl(), () => {
          if (this.purchasingSession === session) this.purchasingSession = null;
        });
      },
    };
  }

  /** Pro is bought on the website on HarmonyOS (no store channel): the pricing page in the user's language. */
  private pricingUrl(): string {
    return `https://pressay.ai${WEB_PREFIX[this.locale()] ?? '/en'}/pricing/`;
  }

  private openWeb(url: string, failed?: () => void): void {
    try {
      this.context
        .startAbility({
          action: 'ohos.want.action.viewData',
          entities: ['entity.system.browsable'],
          uri: url,
        })
        .catch(() => {
          failed?.();
          this.showNotice(url, 'warning');
        });
    } catch {
      failed?.();
      this.showNotice(url, 'warning');
    }
  }

  // MARK: Actions (KeyboardActions)

  surfaceReady(): void {
    this.surfaceReady_ = true;
    this.publishModel();
  }

  insertText(text: string): void {
    this.dropDictationUndo();
    void this.client?.insertText(text);
  }

  /** Any key typed on Pressay ends undo / redo of the latest dictation (Android `dropDictationUndo`). */
  private dropDictationUndo(): void {
    if (this.dictationUndo.clear()) this.publishModel();
  }

  /**
   * Undo key: take back the latest voice write (a dictation or translation insert, or a command result put back to
   * its material), only while the written text still sits right before the cursor with nothing selected; otherwise
   * drop the key and leave the host alone (Android `undoDictation`).
   */
  undoDictation(): void {
    const client = this.client;
    if (this.secureInput || this.runActive() || this.rewriting || !client) return;
    let before: string | null = null;
    try {
      before = client.getForwardSync(this.dictationUndo.undoWindow());
    } catch {
      before = null;
    }
    const step = this.dictationUndo.undo(before, this.hasSelectionRange());
    if (step !== null) {
      if (this.applyUndoStep(client, step)) this.endObservation();
      else this.dictationUndo.clear();
    }
    this.publishModel();
  }

  /** Redo key: write the undone text again, only while the text before the cursor is what undo left. */
  redoDictation(): void {
    const client = this.client;
    if (this.secureInput || this.runActive() || this.rewriting || !client) return;
    let before: string | null = null;
    try {
      before = client.getForwardSync(this.dictationUndo.redoWindow());
    } catch {
      before = null;
    }
    const step = this.dictationUndo.redo(before, this.hasSelectionRange());
    if (step !== null && !this.applyUndoStep(client, step)) this.dictationUndo.clear();
    this.publishModel();
  }

  /** Delete right before the cursor ("forward" on HarmonyOS), then write at it. */
  private applyUndoStep(client: inputMethodEngine.InputClient, step: UndoStep): boolean {
    try {
      if (step.delete > 0) client.deleteForwardSync(step.delete);
      if (step.write) client.insertTextSync(step.write);
      return true;
    } catch {
      return false;
    }
  }

  /** Writes the composition inline into the host (candidates.md). Never called before the engine is wired up;
   * when the host does not support preview text, only the final commit is written. */
  setComposition(text: string): void {
    this.dropDictationUndo();
    const client = this.client;
    if (!client) return;
    try {
      // Empty means "remove the composition" (iOS setMarkedText("") / Android setComposingText("")): the
      // composer then inserts the committed text. finishTextPreview alone would keep the preview as real
      // text ("ni hao你好"), so blank the preview first. Sync calls keep the order relative to insertText.
      client.setPreviewTextSync(text, { start: -1, end: -1 });
    } catch {
      // Host does not support preview text: composition stays in the surface's candidate bar and is committed
      // as a whole on confirmation.
    }
    if (text) return;
    try {
      // Separate from the blanking above: even if the host refuses an empty preview, end the preview session.
      client.finishTextPreviewSync();
    } catch {
      /* no preview session */
    }
  }

  /** Backspace: InputClient.deleteForward deletes the character before the cursor. */
  deleteBackward(): void {
    this.dropDictationUndo();
    void this.client?.deleteForward(1);
  }

  performReturn(): void {
    this.dropDictationUndo();
    const client = this.client;
    if (!client) return;
    // Enter often sends the message: read the field once more before the host handles it.
    this.endObservationOnReturn();
    if (
      this.enterKeyType === inputMethodEngine.ENTER_KEY_TYPE_UNSPECIFIED ||
      this.enterKeyType === inputMethodEngine.ENTER_KEY_TYPE_NEWLINE
    ) {
      void client.insertText('\n');
    } else {
      void client.sendKeyFunction(this.enterKeyType);
    }
  }

  /** Switching only changes the pane, layout and engine (switching.md); an in-flight run is unaffected. */
  selectKeyboard(id: string): void {
    if (!this.enabledKeyboardIds.includes(id)) return;
    this.selectedKeyboardId = id;
    if (id !== VOICE) this.lastTypingKeyboardId = id;
    this.writeKeyboardFile({ selectedKeyboardId: id });
    this.publishModel();
  }

  /** Add entry on the switcher bar when the list has no typing pane: opens the main app's keyboards page
   * (manage.md). */
  openKeyboardSettings(): void {
    this.openSettingsPage('pressay://keyboards');
  }

  openTranslationSettings(): void {
    this.openSettingsPage('pressay://translation');
  }

  private openSettingsPage(uri: string): void {
    const want = {
      bundleName: this.context.applicationInfo.name,
      abilityName: 'EntryAbility',
      uri,
    };
    try {
      this.context
        .startAbility(want)
        .catch(() => this.showNotice(this.tr('unsupported'), 'warning'));
    } catch {
      this.showNotice(this.tr('unsupported'), 'warning');
    }
  }

  /**
   * Capsule press (gestures.md, single meaning): while a run is active, a tap means only one thing: stop. From
   * idle, a tap dictates; holding past HOLD_HINT_MS opens the translation picker when the account has
   * translation targets, and otherwise hints how to add them (Android `showHoldHint`).
   */
  voicePressIn(_timestampMs: number): void {
    if (this.session?.retryReady) this.abortRun();
    if (this.pressing === 'command' || this.runActive() || this.session?.running) return;
    this.pressing = 'capsule';
    this.startHold(() => {
      if (this.translationLanguages().length > 0) this.choosing = true;
      else this.hintText = this.tr('addTranslationLanguages');
    });
    // Nothing records yet; the release decides between dictation, translation and nothing.
    if (!this.rewriting && this.voicePhase === 'idle') this.prepareRun(false);
    this.publishModel();
  }

  voicePressOut(_timestampMs: number, cancelled: boolean): void {
    // "Help me write" still held: a second finger on the capsule changes nothing.
    if (this.pressing === 'command') return;
    const held = this.pressing === 'capsule' && (this.choosing || this.hintText !== null);
    const pressed = this.pressing === 'capsule';
    this.resetPress();
    if (cancelled || held) {
      // Released past the threshold outside a language (or cancelled): back to idle, nothing started.
      this.discardPrepared();
      this.publishModel();
      return;
    }
    this.markVoiceKeyHintSeen();
    if (this.voicePhase === 'listening') {
      void this.session?.stop();
      return;
    }
    if (!pressed || this.voicePhase === 'refining' || this.starting || this.rewriting) {
      this.discardPrepared();
      this.publishModel();
      return;
    }
    this.confirmRun('dictation');
  }

  /**
   * Released on a language in the picker: it must be one of the account's translation targets, or the press
   * counts as cancelled (Android `voiceTranslate`). The run is locked like a dictation: tap again to stop.
   */
  voiceTranslate(_timestampMs: number, language: string): void {
    const choosing = this.pressing === 'capsule' && this.choosing;
    this.resetPress();
    if (!choosing || !this.translationLanguages().includes(language)) {
      this.discardPrepared();
      this.publishModel();
      return;
    }
    this.markVoiceKeyHintSeen();
    this.confirmRun('translation', language);
  }

  /**
   * "Help me write" pressed: the selection is read once, right now, as the material (empty when nothing is
   * selected) and stays frozen for the run. Holding past the threshold opens the rewrite range picker
   * (Android `showHoldHint`).
   */
  commandPressIn(_timestampMs: number): void {
    if (this.session?.retryReady) this.abortRun();
    if (this.pressing !== null || this.runActive() || this.session?.running || this.secureInput)
      return;
    const selection = this.readSelection();
    if (selection === null && this.hasSelectionRange()) {
      // Text is selected but the editor will not hand it over (or take edits): an instruction without its
      // material, or a reply typed over the selection, would both be wrong. Say so instead of recording.
      this.showNotice(this.tr('selectionUnreadable'), 'warning');
      return;
    }
    this.pressing = 'command';
    this.writingContext = this.readWritingContext();
    this.frozenSelection = selection ?? '';
    this.rewriteAnchor = null;
    this.frozenScope = null;
    this.startHold(() => {
      this.rewriteChoosing = true;
    });
    this.prepareRun(true);
    this.publishModel();
  }

  commandPressOut(_timestampMs: number, cancelled: boolean): void {
    if (this.pressing !== 'command') return;
    // Released past the threshold outside a range block (cancel zone): back to idle, nothing started.
    const held = this.rewriteChoosing;
    this.resetPress();
    if (cancelled || held) {
      this.clearFrozenMaterial();
      this.discardPrepared();
      this.publishModel();
      return;
    }
    this.confirmRun('command');
  }

  /**
   * Released on a range in the rewrite picker (Android `commandRange`): that range of the field replaces the
   * selection read at the press as the frozen material, and the command run starts. A blank or unreadable range
   * has nothing to rewrite: say so and go back to idle.
   */
  commandRange(_timestampMs: number, scope: string): void {
    const choosing = this.pressing === 'command' && this.rewriteChoosing;
    this.resetPress();
    const rewriteScope = rewriteScopeOf(scope);
    const anchor = choosing && rewriteScope ? this.readRewriteRange(rewriteScope) : null;
    const range = anchor?.range;
    if (!choosing || !rewriteScope || !range) {
      this.clearFrozenMaterial();
      this.discardPrepared();
      if (choosing)
        this.showNotice(
          this.tr(anchor ? 'rewriteRangeEmpty' : 'rewriteRangeUnreadable'),
          'warning',
        );
      this.publishModel();
      return;
    }
    this.writingContext = undefined;
    this.frozenSelection = range.text;
    this.rewriteAnchor = anchor;
    this.frozenScope = rewriteScope;
    this.confirmRun('command');
  }

  /** One rewrite range around the current cursor; a null snapshot means an unreadable editor. */
  private readRewriteRange(scope: RewriteScope): RewriteAnchor | null {
    const client = this.client;
    if (!client || this.secureInput) return null;
    const selected = this.readSelection();
    if (selected === null) return null;
    try {
      // With a selection, getForward reads before its start and getBackward after its end.
      const before = client.getForwardSync(REWRITE_CONTEXT_LIMIT);
      const after = client.getBackwardSync(REWRITE_CONTEXT_LIMIT);
      return rewriteSnapshot(
        scope,
        Math.min(this.selectionBegin, this.selectionEnd),
        Math.max(this.selectionBegin, this.selectionEnd),
        before,
        selected,
        after,
      );
    } catch {
      return null;
    }
  }

  private clearFrozenMaterial(): void {
    this.writingContext = undefined;
    this.frozenSelection = '';
    this.rewriteAnchor = null;
    this.frozenScope = null;
  }

  private startHold(onHold: () => void): void {
    this.clearHold();
    this.holdTimer = setTimeout(() => {
      this.holdTimer = null;
      if (this.pressing === null) return;
      onHold();
      this.publishModel();
    }, HOLD_HINT_MS);
  }

  private clearHold(): void {
    if (this.holdTimer !== null) clearTimeout(this.holdTimer);
    this.holdTimer = null;
  }

  private resetPress(): void {
    this.clearHold();
    this.pressing = null;
    this.choosing = false;
    this.rewriteChoosing = false;
    this.hintText = null;
  }

  // MARK: Host selection

  private readonly handleSelectionChange = (
    _oldBegin: number,
    _oldEnd: number,
    newBegin: number,
    newEnd: number,
  ): void => {
    // Our own collapse-and-restore while reading the selection must not overwrite the user's range.
    if (this.readingSelection) return;
    this.selectionBegin = newBegin;
    this.selectionEnd = newEnd;
  };

  private readingSelection = false;

  private hasSelectionRange(): boolean {
    return (
      this.selectionBegin >= 0 &&
      this.selectionEnd >= 0 &&
      this.selectionBegin !== this.selectionEnd
    );
  }

  /**
   * Selected host text, or '' when nothing is selected; null when it cannot be read. HarmonyOS has no "selected
   * text" call, and with a selection getForward reads before the selection's start, not the selection itself.
   * So: collapse the cursor to the selection end, read the selection's length before it, then select the same
   * range again. Editors that refuse IME edits while their selection menu is up (Notes) refuse this too: null.
   */
  private readSelection(): string | null {
    const client = this.client;
    if (this.secureInput || !client) return null;
    const anchor = this.selectionBegin;
    const focus = this.selectionEnd;
    const begin = Math.min(anchor, focus);
    const end = Math.max(anchor, focus);
    if (begin < 0 || end === begin) return '';
    this.readingSelection = true;
    let text: string | null = null;
    try {
      client.selectByRangeSync({ start: end, end });
    } catch {
      this.readingSelection = false;
      return null;
    }
    try {
      const read = client.getForwardSync(end - begin);
      text = read.length === end - begin ? read : null;
    } catch {
      text = null;
    }
    try {
      // Restore as start <= end: a backwards range may be refused.
      client.selectByRangeSync({ start: begin, end });
    } catch {
      // The host now has a collapsed cursor where the selection was. Reporting the text would let a "replace"
      // insert next to the original instead of over it.
      hilog.warn(0x5052, 'PressayIme', 'selection restore failed');
      text = null;
    } finally {
      this.readingSelection = false;
    }
    return text;
  }

  /** Top bar ×: explicit abort (abort.md). */
  abortRun(): void {
    this.endDeliveryWait();
    // Text already formed is kept in history as "closed" (Android `abortActiveRun`): no host write, no
    // clipboard. A command's spoken instruction is not body text and is not kept.
    const run = this.run;
    const session = this.session;
    if (
      run &&
      session &&
      run.session === session &&
      session.isConfirmed &&
      this.canDeliver(run) &&
      run.mode !== 'command'
    ) {
      const formed = session.formedText();
      if (formed) {
        this.recordHistory(run.ownerId, {
          runId: session.serverRunId || run.localId,
          recordingId: session.recordingId,
          status: 'closed',
          text: formed,
          appName: run.appName,
          mode: run.mode,
          wordCount: countWords(formed),
          detectedLanguage: null,
          durationMs: Date.now() - session.pressedAt,
          transcript: session.rawTranscript(),
          context: run.context,
        });
      }
    }
    this.run = null;
    this.session?.cancel();
    // Android `abortActiveRun` reports run_cancelled for a confirmed run, listening or waiting for its rewrite.
    // Taken after cancel(): the diagnostics are frozen by then.
    this.reportRunTerminal(
      this.takeRunEventTarget(run, session) ?? this.rewriteTarget,
      'run_cancelled',
    );
    this.rewriteTarget = null;
    this.starting = false;
    // A rewrite in flight is aborted, so the server stops the model call; a late reply finds a newer generation.
    this.cancelActiveRewrite();
    this.rewriteGeneration += 1;
    this.rewriting = false;
    this.clearFrozenMaterial();
    this.publishModel();
  }

  /** "Remind me later" on a recommended update: silenced for 24 hours, for the main app too. */
  dismissVersionNotice(id: number): void {
    const visible = this.notice;
    if (!visible || visible.id !== id || visible.kind !== 'version-recommended') return;
    this.policy.dismiss();
    this.versionNotice = null;
    this.notice = null;
    this.publishModel();
  }

  noticeVisibility(id: number, visible: boolean): void {
    const current = this.notice;
    if (current?.id !== id || current.kind !== 'learning') return;
    if (!visible && this.noticeTimer !== null) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
      current.remaining = Math.max(1, this.learningUntil - Date.now());
    } else if (visible && this.noticeTimer === null) this.armNoticeTimer(id);
  }

  noticeAction(id: number): void {
    const current = this.notice;
    if (!current || current.id !== id) return;
    const perform = current.perform;
    if (current.kind === 'learning') {
      perform?.();
      return;
    }
    // A version notice stays (the update has not happened yet); a read-once notice goes with its click.
    if (current.kind !== 'version-required' && current.kind !== 'version-recommended')
      this.clearNotice();
    perform?.();
  }

  haptic(): void {
    if (!this.keyboardHaptics || !this.keyboardVisible || this.destroyed) return;
    try {
      void vibrator
        .startVibration({ type: 'time', duration: 8 }, { id: 0, usage: 'touch' })
        .catch(() => {});
    } catch {
      // Device does not support it or the user turned off haptics: stay silent.
    }
  }

  log(message: string): void {
    hilog.warn(0x5052, 'PressayKeyboardSurface', '%{public}s', message);
  }

  private markVoiceKeyHintSeen(): void {
    if (this.voiceKeyHintSeen) return;
    this.voiceKeyHintSeen = true;
    this.writeKeyboardFile({ voiceKeyHintSeen: true });
  }

  // MARK: Dictation

  /** The run being pressed or running: what history needs, frozen at the press. */
  private run: ActiveRun | null = null;

  /**
   * The session of a press that is not confirmed yet (Android `pendingCapture`): created at the press, but its
   * microphone only opens in confirmRun(), so holding, choosing and cancelling never record.
   */
  private pendingCapture: ImeVoiceSession | null = null;

  /**
   * Press-in on the capsule or "Help me write" (Android `prepareRecording`): check the preconditions and freeze the
   * context, but do not open the mic; confirmRun() starts the capture and the network together. `command` decides
   * only whether the dictation context is captured (command runs never carry one).
   */
  private prepareRun(command: boolean): void {
    if (this.secureInput || this.session?.running) return;
    // A new run replaces the latest dictation: what was undoable before it no longer is.
    this.dictationUndo.clear();
    // A blocked build records nothing: say so and look again in case it was lifted (Android `prepareRecording`).
    if (this.policy.blocked()) {
      this.showVersionNotice(true);
      this.checkVersionPolicy('auto');
      return;
    }
    // Preconditions before the mic opens (Android `prepareRecording`): each one the keyboard cannot fix itself
    // gets a notice that opens Pressay, where the user signs in, consents, or grants the microphone.
    const auth = this.store.authSnapshot();
    const blocker = this.runBlocker(auth);
    if (blocker !== null) {
      this.showNotice(this.tr(blocker), 'error', 'message', this.openAppAction());
      return;
    }
    const { ownerId, accessToken } = auth;
    if (!ownerId || !accessToken) return;
    const appName = this.hostBundle;
    const context = command ? undefined : this.captureContext(ownerId);
    const localId = util.generateRandomUUID(false);
    this.purchasingSession = null;
    const originalHost = this.hostGeneration;
    const originalBegin = this.selectionBegin;
    const originalEnd = this.selectionEnd;
    const session = new ImeVoiceSession(
      this.store,
      this.clientHeader,
      i18n.System.getSystemLocale(),
      {
        onPhase: (phase, delivering) => {
          if (this.session !== session) return;
          // The time-limit line belongs to listening only (Android clears `voiceWarning` when it ends).
          if (phase !== 'listening') this.durationWarning = null;
          if (phase === 'idle') {
            if (!delivering) this.endDeliveryWait(session);
            if (!this.deliveryWait && this.notice?.kind === 'file-asr') this.clearNotice();
          }
          this.voicePhase = phase;
          this.starting = false;
          this.publishModel();
        },
        onLive: () => {},
        onLevel: (level) => {
          const now = Date.now();
          if (now - this.lastLevelAt < LEVEL_THROTTLE_MS) return;
          this.lastLevelAt = now;
          keyboardBridge.emit(LEVEL_EVENT, { level: Math.max(0, Math.min(1, level)) });
        },
        onDone: (result) => {
          const run = this.run;
          if (!run || run.session !== session) return;
          if (!this.canDeliver(run)) {
            this.endDeliveryWait(session);
            this.run = null;
            this.clearDetachedStop();
            this.detachedSession = null;
            this.clearFrozenMaterial();
            return;
          }
          const target = this.takeRunEventTarget(run, session);
          if (this.detachedSession === session) {
            this.detachedSession = null;
            this.endDeliveryWait(session);
            this.landDetachedRun(run, result, target);
            return;
          }
          if (!this.ownsEditor(run)) {
            this.endDeliveryWait(session);
            this.run = null;
            this.reportRunTerminal(target, 'run_cancelled');
            return;
          }
          this.finishRun(run, result, target);
          this.scheduleQuotaNotice(run.ownerId, run.quotaBefore);
        },
        onEmpty: () => {
          if (this.detachedSession === session) this.detachedSession = null;
          // No speech heard: not a failure, nothing delivered (Android `PressayVoiceOutcome.Empty`).
          this.reportRunTerminal(this.takeRunEventTarget(this.run, session), 'run_empty');
        },
        onFailed: (key, recovery, reason) => {
          if (this.detachedSession === session) this.detachedSession = null;
          if (this.session !== session) return;
          // Android `failVoice`: every failure without a deliverable result is a run_failed.
          this.reportRunTerminal(
            this.takeRunEventTarget(this.run, session),
            'run_failed',
            reason ?? 'service_unavailable',
          );
          this.starting = false;
          this.clearFrozenMaterial();
          this.resetPress();
          if (recovery === 'client_unsupported') {
            // The server refused this build: the block is shared with the main app and shown until updated.
            this.checkVersionPolicy('rejected');
            this.showVersionNotice(true);
            return;
          }
          const message = voiceFailureText(key, this.locale());
          this.showNotice(
            session.recordingId ? `${message}${this.tr('recordingKept')}` : message,
            'error',
            'message',
            recovery === 'quota_exhausted'
              ? this.upgradeAction()
              : recovery === 'open_app'
                ? this.openAppAction()
                : null,
          );
        },
        onDuration: (remainingMs, urgent) => {
          if (this.session !== session) return;
          this.durationWarning = urgent
            ? this.tr('durationUrgent').replace('{seconds}', String(remainingSeconds(remainingMs)))
            : this.tr('durationGentle');
          this.publishModel();
        },
        onRetry: (temporary) => {
          this.endDeliveryWait(session);
          if (this.session !== session) return;
          const valid = (): boolean =>
            this.keyboardVisible &&
            !this.secureInput &&
            this.hostGeneration === originalHost &&
            this.store.authSnapshot().ownerId === ownerId &&
            (!command ||
              (originalBegin >= 0 &&
                this.selectionBegin === originalBegin &&
                this.selectionEnd === originalEnd &&
                (this.frozenScope !== null
                  ? this.matchesRewriteAnchor(this.frozenScope, this.rewriteAnchor)
                  : this.readSelection() === this.frozenSelection &&
                    !!this.writingContext &&
                    JSON.stringify(this.writingContext) ===
                      JSON.stringify(this.readWritingContext()))));
          if (!valid()) return this.abortRun();
          this.showNotice(
            this.tr(temporary ? 'asrTransient' : 'asrPending'),
            'warning',
            'file-asr',
            {
              label: this.tr('asrRetry'),
              perform: () => {
                if (this.session !== session || !session.retryReady) return;
                if (!valid()) return this.abortRun();
                this.showNotice(this.tr('asrRunning'), 'info', 'file-asr', {
                  label: this.tr('asrCancel'),
                  perform: () => {
                    if (this.session === session) this.abortRun();
                  },
                });
                session.retryFile();
              },
            },
          );
        },
        onStopped: () => {
          if (this.run?.session === session) this.startDeliveryWait(this.run);
        },
      },
      context ?? null,
      {
        store: this.recordings,
        id: localId,
        practice:
          this.hostBundle === this.context.applicationInfo.name &&
          this.store.onboardingCoach() !== null,
      },
    );
    this.endDeliveryWait();
    this.session = session;
    this.run = {
      hostGeneration: originalHost,
      session,
      ownerId,
      accessToken,
      appName,
      context,
      mode: command ? 'command' : 'dictation',
      localId,
      quotaBefore: null,
      eventTaken: false,
    };
    this.pendingCapture = session;
  }

  // Account authorization can outlive the editor. Only the original visible input
  // session may receive a write, an undo record or a learning window.
  private ownsEditor(run: ActiveRun): boolean {
    return (
      this.keyboardVisible &&
      this.session === run.session &&
      this.hostGeneration === run.hostGeneration
    );
  }

  /** A host write, fallback copy or history row belongs to the session that prepared the run. */
  private canDeliver(run: DeliveryIdentity): boolean {
    if (this.destroyed || this.secureInput) return false;
    const auth = this.store.authSnapshot();
    return (
      auth.ownerId === run.ownerId &&
      auth.accessToken === run.accessToken &&
      this.store.hasDataSendingConsent(auth.ownerId)
    );
  }

  /** The first unmet run precondition, as its notice key; null when a run may start. */
  private runBlocker(auth = this.store.authSnapshot()): string | null {
    if (!auth.accessToken || !auth.ownerId) return 'sessionExpired';
    if (!this.store.hasDataSendingConsent(auth.ownerId)) return 'consentRequired';
    if (!this.fullExperience) return 'fullExperience';
    if (!this.microphoneGranted()) return 'microphonePermission';
    return null;
  }

  /** Same check as the main app's `PressayMobileRuntimeModule.microphoneState` (the grant is per bundle). */
  private microphoneGranted(): boolean {
    try {
      const status = abilityAccessCtrl
        .createAtManager()
        .checkAccessTokenSync(
          this.context.applicationInfo.accessTokenId,
          'ohos.permission.MICROPHONE',
        );
      return status === abilityAccessCtrl.GrantStatus.PERMISSION_GRANTED;
    } catch (error) {
      // Unknown: let the capturer decide; a failure to open the mic still offers to open Pressay.
      hilog.warn(0x5052, 'PressayIme', 'microphone check failed: %{public}s', String(error));
      return true;
    }
  }

  private openAppAction(): { label: string; perform: () => void } {
    return { label: this.tr('openApp'), perform: () => this.openMainApp() };
  }

  /** Android `openMainApp`: bring up Pressay's main ability; if the system refuses, say how to get there. */
  private openMainApp(): void {
    const fallback = (): void => this.showNotice(this.tr('openAppManually'), 'warning');
    try {
      this.context
        .startAbility({
          bundleName: this.context.applicationInfo.name,
          abilityName: 'EntryAbility',
        })
        .catch(fallback);
    } catch {
      fallback();
    }
  }

  /**
   * The run's terminal event target, taken at most once per run (Android `runTerminalTarget`): only a confirmed run
   * of the account still signed in, never beside a secure field. Call it after the session closed, so the ASR
   * diagnostics are the frozen terminal snapshot. Null when there is nothing to report.
   */
  private takeRunEventTarget(
    run: ActiveRun | null,
    session: ImeVoiceSession | null,
  ): RunEventTarget | null {
    if (!run || !session || run.session !== session || run.eventTaken) return null;
    run.eventTaken = true;
    if (!session.isConfirmed || !this.canDeliver(run)) return null;
    return {
      eventId: run.localId,
      mode: run.mode,
      ownerId: run.ownerId,
      serverRunId: session.serverRunId,
      pressedAt: session.pressedAt,
      diagnostics: session.asrDiagnostics(),
      sent: false,
    };
  }

  /** Send the run's one terminal event (best effort; the consent and token gate is in sendClientEvent). */
  private reportRunTerminal(
    target: RunEventTarget | null,
    name: RunTerminalName,
    reason?: RunFailureReason,
  ): void {
    if (!target || target.sent) return;
    target.sent = true;
    sendClientEvent(
      this.store,
      this.clientHeader,
      target.ownerId,
      runTerminalBody({
        eventId: target.eventId,
        name,
        mode: target.mode,
        clientVersion: CLIENT_VERSION,
        reason,
        serverRunId: target.serverRunId,
        pressedAt: target.pressedAt,
        diagnostics: target.diagnostics,
      }),
    );
  }

  /** Where the text went (Android `reportLanding`): field, clipboard, History, or a delivery failure. */
  private reportDelivery(
    target: RunEventTarget | null,
    status: HistoryStatus,
    savedToHistory: boolean,
  ): void {
    const event = deliveryEvent(
      status === 'inserted' ? 'inserted' : status === 'copied' ? 'copied' : 'failed',
      savedToHistory,
    );
    this.reportRunTerminal(target, event.name, event.reason);
  }

  /** A confirmed run was cancelled without an explicit abort (field left, teardown): Android `run_cancelled`. */
  private reportCancelled(session: ImeVoiceSession): void {
    this.reportRunTerminal(this.takeRunEventTarget(this.run, session), 'run_cancelled');
  }

  /** The session prepared at press-in, while still unconfirmed. */
  private preparedSession(): ImeVoiceSession | null {
    const session = this.session;
    if (!session || session.isConfirmed) return null;
    return session.running || session === this.pendingCapture ? session : null;
  }

  /** A press that ends without a run (cancelled, released outside a language): keep nothing. */
  private discardPrepared(): void {
    const session = this.preparedSession();
    if (!session) return;
    if (session === this.pendingCapture) {
      // Never started: there is no microphone to close and nothing to report.
      this.pendingCapture = null;
      this.session = null;
      if (this.run?.session === session) this.run = null;
      return;
    }
    session.cancel();
    if (this.run?.session === session) this.run = null;
  }

  /** The press is confirmed: fix the mode and let the session go to the network. */
  private confirmRun(mode: RunMode, language: string | null = null): void {
    const session = this.preparedSession();
    const run = this.run;
    if (
      !this.fullExperience ||
      !session ||
      !run ||
      run.session !== session ||
      !this.canDeliver(run)
    ) {
      this.discardPrepared();
      this.publishModel();
      return;
    }
    run.mode = mode;
    this.clearNotice();
    this.runMode = mode;
    this.translationLanguage = mode === 'translation' ? language : null;
    if (mode !== 'command') this.clearFrozenMaterial();
    this.starting = true;
    this.succeededShowing = false;
    this.durationWarning = null;
    this.publishModel();
    // Note the quota level to compare with after delivery; the same `/me` read tells the session whether file
    // recovery is allowed for this account.
    const token = run.accessToken;
    const slot = this.warmAccount;
    this.warmAccount = null;
    run.quotaBefore =
      slot && token === slot.token && run.ownerId === slot.owner && Date.now() < slot.until
        ? slot.result
        : requestQuotaSnapshot(this.store, token, this.clientHeader);
    // `T_confirm`: the microphone opens now. prepare() takes the account synchronously, before its first await, so
    // confirm() may follow at once; a failed prepare() has already ended the session and confirm() does nothing.
    let microphone: Promise<boolean> = Promise.resolve(true);
    if (session === this.pendingCapture) {
      this.pendingCapture = null;
      microphone = session.prepare();
    }
    void session.confirm(mode, language, run.quotaBefore);
    // A run that may outlive the keyboard (see detachOrCancelRun) records through the main app, which holds the
    // continuous task the input method cannot get. It must be asked while the keyboard is still visible, once the
    // IME's own microphone is open (the main app's audio continues from it; useHostCapture needs the capturer).
    // DevEco's emulator stops its shared input when the first capturer closes during handoff.
    // Keep the real IME capturer alive for foreground testing on debug emulators only.
    const foregroundOnly =
      deviceInfo.productModel === 'emulator' &&
      bundleManager.getBundleInfoForSelfSync(
        bundleManager.BundleFlag.GET_BUNDLE_INFO_WITH_APPLICATION,
      ).appInfo?.debug === true;
    if (mode !== 'command' && !foregroundOnly)
      void microphone.then((opened) => {
        if (opened && this.run === run && this.canDeliver(run))
          session.useHostCapture(this.context, this.store.root, run.localId);
      });
    // The run is going to the network: refresh the version ruling (Android checks when a run leaves idle).
    this.checkVersionPolicy('auto');
    // The account remembers the language picked last (Android `PressayTranslationChoiceClient`).
    if (mode === 'translation' && language)
      rememberTranslationLanguage(this.store, this.clientHeader, run.ownerId, language);
  }

  /**
   * Dictation context at the press (Android `PressayWirePayloads.dictationContext`): host bundle and up to 1000
   * characters on each side of the cursor, sealed with the account's public key. Plain context never leaves the
   * process; when sealing fails the run goes without context and history stores null.
   */
  private captureContext(ownerId: string | null): Record<string, unknown> | null {
    const client = this.client;
    if (this.secureInput || !client || !ownerId) return null;
    let before = '';
    let after = '';
    try {
      before = client.getForwardSync(CONTEXT_SIDE_LIMIT);
    } catch {
      before = '';
    }
    try {
      after = client.getBackwardSync(CONTEXT_SIDE_LIMIT);
    } catch {
      after = '';
    }
    const context: Record<string, unknown> = {};
    const appId = this.hostBundle ? this.hostBundle.slice(0, 512) : '';
    if (appId) context.appId = appId;
    const input: Record<string, string> = {};
    if (before) input.before = clipEnd(before, CONTEXT_SIDE_LIMIT);
    if (after) input.after = clipStart(after, CONTEXT_SIDE_LIMIT);
    if (Object.keys(input).length > 0) context.input = input;
    if (Object.keys(context).length === 0) return null;
    const key = this.store.encryptionPublicKey(ownerId);
    if (!key) return null;
    const sealed = sealContext(JSON.stringify(context), key);
    if (!sealed) return null;
    try {
      return JSON.parse(sealed) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  private finishRun(run: ActiveRun, result: RunResult, target: RunEventTarget | null): void {
    if (this.run === run) this.run = null;
    if (!this.canDeliver(run)) return;
    const { mode, ownerId, appName, context } = run;
    // A new write settles the previous observation window first.
    this.endObservation();
    if (mode === 'command') {
      this.runCommand(run, result, target);
      return;
    }
    const record = (status: HistoryStatus): boolean => {
      // Only a dictation written straight into the field opens a window (Android `opensObservation`).
      if (this.ownsEditor(run) && status === 'inserted' && result.partialAsr)
        this.showNotice(
          this.tr(
            mode === 'translation'
              ? 'check_translation'
              : result.quality === 'raw_recovery'
                ? 'check_raw'
                : 'check_dictation',
          ),
          'warning',
        );
      if (this.ownsEditor(run) && status === 'inserted' && mode === 'dictation')
        this.scheduleObservation(result.text, ownerId, target);
      return recordRow(status);
    };
    const recordRow = (status: HistoryStatus): boolean =>
      this.recordHistory(ownerId, {
        runId: result.runId,
        recordingId: result.recordingId,
        diagnostics: target?.diagnostics,
        status,
        text: result.text,
        appName,
        mode,
        wordCount: result.wordCount,
        detectedLanguage: result.detectedLanguage,
        durationMs: result.durationMs,
        transcript: result.transcript,
        context,
      });
    // A translation whose model failed hard comes back as the untranslated transcript: never type that into
    // the host as if it were the translation (Android `PressayTranslationTargets.writesHost`). It is copied and
    // kept in history as "closed" (Android `landInHistory`).
    if (mode === 'translation' && result.quality === 'raw_recovery') {
      this.copyFallback(run, result.text, (status) => {
        this.recordDictionaryUsage(ownerId, result.runId, result.text, status);
        this.reportDelivery(target, status, record('closed'));
      });
      return;
    }
    this.deliver(
      run,
      result.text,
      (status) => {
        this.recordDictionaryUsage(ownerId, result.runId, result.text, status);
        this.reportDelivery(target, status, record(status));
      },
      mode,
    );
  }

  /**
   * A run was written into one of Pressay's own fields (the onboarding practice pages): tell the main app, which
   * runs in another process (Android emits `PressayKeyboardRunInserted` in-process). The event goes to our own
   * bundle only.
   */
  private announceRunInserted(mode: RunMode): void {
    const self = this.context.applicationInfo.name;
    if (this.hostBundle !== self) return;
    try {
      commonEventManager.publish(
        KEYBOARD_RUN_INSERTED_EVENT,
        { bundleName: self, data: mode },
        () => undefined,
      );
    } catch (error) {
      hilog.warn(
        0x5052,
        'PressayIme',
        'run inserted event failed: %{public}s',
        String((error as Error)?.message ?? error),
      );
    }
  }

  /**
   * A history row was appended: tell the main app, which rereads the log only while it is in front (Android
   * `PressayKeyboardRunBroker.historyAppended`). Sent for every host app, since Pressay may be in front in split
   * screen; no data, and only to our own bundle.
   */
  private announceHistoryChanged(): void {
    const self = this.context.applicationInfo.name;
    try {
      commonEventManager.publish(
        KEYBOARD_HISTORY_CHANGED_EVENT,
        { bundleName: self },
        () => undefined,
      );
    } catch (error) {
      hilog.warn(
        0x5052,
        'PressayIme',
        'history changed event failed: %{public}s',
        String((error as Error)?.message ?? error),
      );
    }
  }

  /** A run whose keyboard went away: History as "closed" plus the clipboard, never the host (`landInHistory`). */
  private landDetachedRun(run: ActiveRun, result: RunResult, target: RunEventTarget | null): void {
    if (this.run === run) this.run = null;
    if (!this.canDeliver(run)) return;
    const { mode, ownerId, appName, context } = run;
    const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, result.text);
    // Assigned below, before the pasteboard settles: the event says clipboard, else History, else failed.
    let saved = false;
    void pasteboard
      .getSystemPasteboard()
      .setData(data)
      .then(
        () => {
          if (!this.canDeliver(run)) return;
          this.recordDictionaryUsage(ownerId, result.runId, result.text, 'copied');
          this.reportDelivery(target, 'copied', saved);
        },
        () => {
          if (this.canDeliver(run)) this.reportDelivery(target, 'failed', saved);
        },
      );
    saved = this.recordHistory(ownerId, {
      runId: result.runId,
      recordingId: result.recordingId,
      diagnostics: target?.diagnostics,
      status: 'closed',
      text: result.text,
      appName,
      mode,
      wordCount: result.wordCount,
      detectedLanguage: result.detectedLanguage,
      durationMs: result.durationMs,
      transcript: result.transcript,
      context,
    });
  }

  // MARK: Onboarding coach (Android `refreshOnboardingCoach`)

  private coach: 'dictation' | 'translation' | 'command' | null = null;
  private coachTimer: number | null = null;

  /** The coach only shows inside Pressay's own practice pages, on a visible, non-secure keyboard. */
  private refreshCoach(): void {
    const hostIsSelf = this.hostBundle === this.context.applicationInfo.name;
    const next =
      this.secureInput || !hostIsSelf || !this.keyboardVisible
        ? null
        : this.store.onboardingCoach();
    if (hostIsSelf && this.keyboardVisible && !this.secureInput) {
      if (this.coachTimer === null)
        this.coachTimer = setInterval(() => this.refreshCoach(), COACH_POLL_MS);
    } else {
      this.stopCoachPolling();
    }
    if (next === this.coach) return;
    this.coach = next;
    // A practice page wants the voice face: switch to it as if the user had swiped (persisted like a swipe).
    if (
      next !== null &&
      !this.runActive() &&
      !this.session?.running &&
      this.activeVoicePaneId() === null &&
      this.enabledKeyboardIds.includes(VOICE)
    ) {
      this.selectKeyboard(VOICE);
      return;
    }
    this.publishModel();
  }

  private stopCoachPolling(): void {
    if (this.coachTimer !== null) clearInterval(this.coachTimer);
    this.coachTimer = null;
  }

  // MARK: Dictionary observation window (Android `scheduleDictionaryObservation` and friends)

  private observation: DictionaryObservation | null = null;
  private observationOwnerId: string | null = null;
  private observationHost: string | null = null;
  private observationGeneration = 0;
  /** Event target of the run whose dictation the window watches (Android `observationRunId`). */
  private observationTarget: RunEventTarget | null = null;
  private observationTimer: number | null = null;

  /**
   * A dictation was written straight into the field: after the host settles, open a window that watches the
   * user's edits; the settlement may ask the server which corrected words to learn. One window at a time; never
   * in secure fields.
   */
  private scheduleObservation(
    insertedText: string,
    ownerId: string | null,
    target: RunEventTarget | null,
  ): void {
    this.endObservation();
    const generation = this.hostGeneration;
    this.observationTimer = setTimeout(() => {
      this.observationTimer = null;
      if (this.hostGeneration !== generation || this.store.authSnapshot().ownerId !== ownerId)
        return;
      this.startObservation(insertedText, ownerId, target);
    }, OBSERVATION_OPEN_DELAY_MS);
  }

  private startObservation(
    insertedText: string,
    ownerId: string | null,
    target: RunEventTarget | null,
  ): void {
    this.endObservation();
    if (this.secureInput || !this.keyboardVisible || !ownerId) return;
    if (!this.store.hasDataSendingConsent(ownerId)) return;
    const snapshot = this.readFieldSnapshot();
    if (snapshot === null) return;
    const session = DictionaryObservation.open(insertedText, snapshot, Date.now());
    if (!session) return;
    this.observation = session;
    this.observationOwnerId = ownerId;
    this.observationHost = this.hostBundle;
    this.observationGeneration = this.hostGeneration;
    this.observationTarget = target;
    this.observationTimer = setTimeout(() => this.pollObservation(), OBSERVATION_POLL_MS);
  }

  /**
   * Text around the cursor (up to 5000 units each side). HarmonyOS has no "selected text" call and reading the
   * selection means moving it, so a window ends while something is selected (the last snapshot is settled).
   */
  private readFieldSnapshot(): string | null {
    const client = this.client;
    if (this.secureInput || !client || this.hasSelectionRange()) return null;
    try {
      return observationSnapshot(client.getForwardSync(5000), '', client.getBackwardSync(5000));
    } catch {
      return null;
    }
  }

  private pollObservation(): void {
    this.observationTimer = null;
    const session = this.observation;
    if (!session) return;
    const owner = this.store.authSnapshot().ownerId;
    if (
      this.hostGeneration !== this.observationGeneration ||
      !this.keyboardVisible ||
      owner !== this.observationOwnerId ||
      !this.store.hasDataSendingConsent(owner)
    ) {
      this.endObservation();
      return;
    }
    const snapshot = this.readFieldSnapshot();
    // A failed read or a cleared field (often the host's send button) ends the window on the last good snapshot.
    if (snapshot === null || snapshot === '') {
      this.endObservation();
      return;
    }
    if (session.observe(snapshot, Date.now())) {
      this.endObservation(true);
      return;
    }
    this.observationTimer = setTimeout(() => this.pollObservation(), OBSERVATION_POLL_MS);
  }

  /** Return key: take one last snapshot before the host handles Enter, then settle as confirmed. */
  private endObservationOnReturn(): void {
    const session = this.observation;
    if (!session) return;
    const snapshot = this.readFieldSnapshot();
    if (snapshot) session.observe(snapshot, Date.now());
    this.endObservation(snapshot !== null);
  }

  /**
   * Settlement: only an edited (not rewritten) result is sent to the server, once; the learned candidates go to
   * the keyboard's learning log for the main app to merge.
   */
  private endObservation(confirmed = false): void {
    if (this.observationTimer !== null) clearTimeout(this.observationTimer);
    this.observationTimer = null;
    const session = this.observation;
    if (!session) return;
    this.observation = null;
    const target = this.observationTarget;
    this.observationTarget = null;
    if (this.secureInput) return;
    // A confirmed settlement adds whether the inserted dictation was edited (Android `endDictionaryObservation`):
    // the same event id as the run's run_editable_inserted, which the server fills in once.
    if (
      confirmed &&
      session.lastContent &&
      target &&
      this.observationOwnerId === this.store.authSnapshot().ownerId
    ) {
      sendClientEvent(
        this.store,
        this.clientHeader,
        this.observationOwnerId,
        runTerminalBody({
          eventId: target.eventId,
          name: 'run_editable_inserted',
          mode: 'dictation',
          clientVersion: CLIENT_VERSION,
          serverRunId: target.serverRunId,
          pressedAt: target.pressedAt,
          diagnostics: target.diagnostics,
          dictationObservation: containsInserted(session.lastContent, session.insertedText)
            ? 'unmodified'
            : 'modified',
        }),
      );
    }
    const outcome = session.outcome();
    hilog.info(0x5052, 'PressayIme', 'dictionary window settled: %{public}s', outcome);
    if (outcome !== 'upload') return;
    const owner = this.observationOwnerId;
    const generation = this.observationGeneration;
    const sessionId = this.learningSession;
    void judgeDictionaryCandidates(
      this.store,
      this.clientHeader,
      owner,
      session.insertedText,
      session.fullFieldBefore,
      session.lastContent,
      this.observationHost,
    ).then((candidates) => {
      hilog.info(
        0x5052,
        'PressayIme',
        'dictionary judged: %{public}d candidate(s)',
        candidates.length,
      );
      if (!owner || owner !== this.store.authSnapshot().ownerId || candidates.length === 0) return;
      const changes = this.store.appendLearned(owner, candidates);
      if (
        !changes.length ||
        sessionId !== this.learningSession ||
        generation !== this.hostGeneration ||
        this.secureInput ||
        !this.keyboardVisible
      )
        return;
      const first = changes[0]!;
      const short = (word: string): string =>
        word.length > 14 ? word.slice(0, 7) + '…' + word.slice(-7) : word;
      const many = changes.length > 1;
      const title = many
        ? this.tr(changes.some((row) => row.previous) ? 'learn_changes' : 'learn_many').replace(
            '{count}',
            String(changes.length),
          )
        : this.tr(first.previous ? 'learn_reading' : 'learn_one').replace(
            '{word}',
            short(first.word),
          );
      const detail =
        many || first.previous
          ? '\n' +
            changes
              .map((row) =>
                row.previous ? short(row.heardAs) + ' → ' + short(row.word) : short(row.word),
              )
              .join(' · ')
          : '';
      this.showNotice(title + detail, 'info', 'learning', {
        label: this.tr(many ? 'learn_all' : 'learn_undo'),
        perform: () => {
          if (owner !== this.store.authSnapshot().ownerId || this.secureInput) return;
          const ok = this.store.undoLearning(owner, changes);
          this.showNotice(
            this.tr(ok ? 'learn_done' : 'learn_failed'),
            'info',
            'learning',
            null,
            ok ? 2400 : NOTICE_VISIBLE_MS,
          );
        },
      });
    });
  }

  /** Same pass-once guard as the Android IME: apply the account's retention to the keyboard log once per account. */
  private compactHistoryOnce(): void {
    const owner = this.store.authSnapshot().ownerId;
    if (!owner) return;
    // Again whenever the account or its retention changes (e.g. switched to "do not save").
    const key = `${owner}\n${String(this.store.preferences(owner).historyRetention)}`;
    if (key === this.compactedOwner) return;
    try {
      this.store.compactKeyboardHistory(owner);
      this.compactedOwner = key;
    } catch (error) {
      hilog.warn(0x5052, 'PressayIme', 'history compact failed: %{public}s', String(error));
    }
  }

  /**
   * One history row per finished run (Android `historyEntry`): the delivered text plus metadata. Nothing is
   * written without a run id or a word count from the server, or when the account changed since the run started
   * (the store re-checks the owner and the retention). Returns whether the row was saved.
   */
  /**
   * Append the run's dictionary hits as one `use` line of the keyboard dictionary log (storage
   * `DICTIONARY_USED_LINE_SCHEMA`, Android `recordDictionaryUsage`); the main app adds them to `frequencyUsed` /
   * `lastUsedAt`. Only for text that reached the field (`inserted`) or the clipboard (`copied`). Independent of
   * history retention. Nothing is written without a hit, under secure input, or after an account change.
   */
  private recordDictionaryUsage(
    ownerId: string | null,
    runId: string,
    text: string,
    status: HistoryStatus,
  ): void {
    if (status !== 'inserted' && status !== 'copied') return;
    if (!ownerId || this.secureInput || this.store.authSnapshot().ownerId !== ownerId) return;
    try {
      const terms = this.store.vocabulary(ownerId).map((term) => term.word);
      const line = this.dictionaryUsage.line(runId, text, terms, new Date().toISOString());
      if (line) this.store.appendDictionaryUsage(ownerId, line);
    } catch (error) {
      hilog.warn(0x5052, 'PressayIme', 'dictionary usage failed: %{public}s', String(error));
    }
  }

  private recordHistory(ownerId: string | null, row: HistoryRow): boolean {
    if (!ownerId || !row.runId || row.wordCount < 0 || !row.text) return false;
    const entry: Record<string, unknown> = {
      id: row.runId,
      recordingId: row.recordingId || row.runId,
      asrComplete: true,
      ...(row.diagnostics ? { diagnostics: { schemaVersion: 1, ...row.diagnostics } } : {}),
      status: row.status,
      text: row.text,
      appName: row.appName,
      detectedLanguage: row.detectedLanguage,
      durationMs: Math.round(row.durationMs),
      wordCount: row.wordCount,
      createdAt: new Date().toISOString(),
    };
    if (row.transcript && row.transcript.trim()) entry.transcript = row.transcript;
    // Context captured at the press is written once, sealed (Android `historyEntry`); never for commands.
    if (row.mode !== 'command' && row.context !== undefined) entry.context = row.context;
    // PressayCommandModePolicy.historyFields
    if (row.mode === 'dictation') entry.mode = 'dictation';
    else if (row.mode === 'translation') {
      entry.mode = 'dictation';
      entry.inputMode = 'translation';
    } else {
      entry.mode = 'command';
      if (row.original && row.instruction)
        entry.command = { original: row.original, instruction: row.instruction };
    }
    try {
      if (this.store.appendKeyboardHistory(ownerId, entry)) {
        this.announceHistoryChanged();
        return true;
      }
      hilog.info(0x5052, 'PressayIme', 'history row not saved');
    } catch (error) {
      hilog.warn(0x5052, 'PressayIme', 'history append failed: %{public}s', String(error));
    }
    return false;
  }

  /** Generation of the pending rewrite: an abort or a new run makes a late reply land nowhere. */
  private rewriteGeneration = 0;
  /** The command request in flight, aborted on cancel or teardown (Android `activeRewrite`). */
  private activeRewrite: PendingRewrite | null = null;

  private cancelActiveRewrite(): void {
    this.activeRewrite?.cancel();
    this.activeRewrite = null;
  }
  /** Terminal event target of the command run whose rewrite is in flight; null otherwise. */
  private rewriteTarget: RunEventTarget | null = null;

  /**
   * Command run finished listening: the instruction is the stable transcript (else the server's tidy text);
   * the frozen selection and the instruction go to /api/v1/commands, and the reply is written back only if the
   * host still has the same selection (Android `executeCommandMode` / `writeBackCommandModeResult`).
   */
  private runCommand(run: ActiveRun, result: RunResult, target: RunEventTarget | null): void {
    const { ownerId, appName } = run;
    const selection = this.frozenSelection;
    const scope = this.frozenScope;
    const anchor = this.rewriteAnchor;
    const writingContext = this.writingContext;
    this.clearFrozenMaterial();
    const instruction = commandInstruction(result.transcript, result.text);
    if (!instruction) {
      this.endDeliveryWait(run.session);
      // No instruction heard is the empty terminal state (Android `executeCommandMode`).
      this.reportRunTerminal(target, 'run_empty');
      this.showNotice(this.tr('keptOriginal'), 'warning');
      return;
    }
    if (!instructionWithinLimit(instruction)) {
      this.endDeliveryWait(run.session);
      // An instruction over the limit fails without being truncated: its tail may hold the user's corrections.
      this.reportRunTerminal(target, 'run_failed', 'command_failed');
      this.showNotice(this.tr('commandFixInput'), 'error');
      return;
    }
    const generation = ++this.rewriteGeneration;
    this.rewriting = true;
    // An explicit abort while the rewrite is in flight reports this run as cancelled.
    this.rewriteTarget = target;
    this.publishModel();
    const pending = rewriteSelection(
      this.store,
      this.clientHeader,
      ownerId,
      selection,
      instruction,
      this.locale(),
      writingContext,
    );
    this.activeRewrite = pending;
    pending.result
      .then((reply) => {
        if (generation !== this.rewriteGeneration) return;
        this.activeRewrite = null;
        this.rewriting = false;
        if (this.rewriteTarget === target) this.rewriteTarget = null;
        // Account switched meanwhile: the reply belongs to the other account, drop it (no event, like Android).
        if (!this.canDeliver(run)) {
          this.endDeliveryWait(run.session);
          this.publishModel();
          return;
        }
        // The spoken instruction is the row's transcript; the word count comes from the reply (Android).
        const recordRow = (status: HistoryStatus): boolean =>
          this.recordHistory(ownerId, {
            runId: result.runId,
            recordingId: result.recordingId,
            diagnostics: target?.diagnostics,
            status,
            text: reply.text,
            appName,
            mode: 'command',
            wordCount: reply.wordCount,
            detectedLanguage: result.detectedLanguage,
            durationMs: result.durationMs,
            transcript: instruction,
            original: selection,
            instruction,
          });
        const record = (status: HistoryStatus): void => {
          this.recordDictionaryUsage(ownerId, result.runId, reply.text, status);
          this.reportDelivery(target, status, recordRow(status));
        };
        if (!this.ownsEditor(run)) {
          this.endDeliveryWait(run.session);
          this.reportRunTerminal(target, 'run_cancelled');
          return;
        }
        if (
          scope === null &&
          JSON.stringify(writingContext) !== JSON.stringify(this.readWritingContext())
        ) {
          hilog.info(0x5052, 'PressayIme', 'rewrite reply: field changed, copied');
          this.copyFallback(run, reply.text, record);
          return;
        }
        if (scope !== null) {
          // A rewrite range: recompute it around the cursor, select exactly it, and insert over it. Anything
          // else (text edited meanwhile, editor refusing the selection) keeps the host as it is.
          const range = this.client
            ? this.selectRewriteRange(scope, selection, reply.delivery, anchor)
            : null;
          if (!range) {
            this.copyFallback(run, reply.text, record);
            return;
          }
          this.deliver(run, reply.text, record, 'command', range.text);
          return;
        }
        const current = this.readSelection();
        // Some editors refuse reads while their selection menu is up. An unreadable but non-empty selection
        // must not count as "nothing selected": inserting would silently replace it.
        const unreadable = current === null && this.hasSelectionRange();
        if (!this.client || unreadable || !canWriteBack(reply.delivery, selection, current)) {
          // Selection moved or the editor is gone: keep the host as it is and hand the text over.
          this.copyFallback(run, reply.text, record);
          return;
        }
        // With the same selection still selected, inserting replaces it; with none, it lands at the cursor.
        this.deliver(
          run,
          reply.text,
          record,
          'command',
          reply.delivery === 'replace' ? selection : '',
        );
      })
      .catch((error: Error) => {
        if (generation !== this.rewriteGeneration) return;
        this.activeRewrite = null;
        this.rewriting = false;
        if (this.rewriteTarget === target) this.rewriteTarget = null;
        this.endDeliveryWait(run.session);
        if (!(error instanceof RewriteError))
          hilog.warn(0x5052, 'PressayIme', 'rewrite failed: %{public}s', String(error));
        this.reportRunTerminal(target, 'run_failed', 'command_failed');
        this.showNotice(
          this.tr(error instanceof RewriteError ? error.key : 'keptOriginal'),
          'error',
        );
      });
  }

  /**
   * Write-back of a rewrite range: the same scope recomputed around the current cursor must be identical to the
   * frozen material (Android `writeBackCommandModeResult`); then exactly that range is selected so the reply's
   * insert replaces it. HarmonyOS reports absolute selection offsets, so the range is the current selection
   * widened by the parts before and after it, then narrowed to the material.
   * Returns the selected range, or null when nothing was selected.
   */
  private matchesRewriteAnchor(scope: RewriteScope, anchor: RewriteAnchor | null): boolean {
    if (
      !anchor ||
      Math.min(this.selectionBegin, this.selectionEnd) !== anchor.start ||
      Math.max(this.selectionBegin, this.selectionEnd) !== anchor.end
    )
      return false;
    return JSON.stringify(this.readRewriteRange(scope)) === JSON.stringify(anchor);
  }

  private selectRewriteRange(
    scope: RewriteScope,
    frozen: string,
    delivery: CommandDelivery,
    anchor: RewriteAnchor | null,
  ): RewriteRange | null {
    const client = this.client;
    const range = anchor?.range;
    if (
      !client ||
      !anchor ||
      !range ||
      !canWriteBack(delivery, frozen, range.text) ||
      !this.matchesRewriteAnchor(scope, anchor)
    )
      return null;
    const start = anchor.start - range.before + range.lead.length;
    const end = anchor.end + range.after - range.gap.length;
    if (start < 0 || end - start !== range.text.length) return null;
    const selected = anchor.start !== anchor.end;
    if (selected && (anchor.start !== start || anchor.end !== end)) return null;
    try {
      if (!selected) client.selectByRangeSync({ start, end });
      // A host may silently ignore the selection. Check both outside edges before insertion.
      if (
        client !== this.client ||
        client.getForwardSync(REWRITE_CONTEXT_LIMIT) !== anchor.left ||
        client.getBackwardSync(REWRITE_CONTEXT_LIMIT) !== anchor.right
      )
        return null;
      return range;
    } catch {
      hilog.warn(0x5052, 'PressayIme', 'rewrite range select failed');
      return null;
    }
  }

  /** Invalidate pending command replies before leaving the editor. */
  private detachRewrite(drop: boolean): void {
    if (!drop && this.rewriteTarget) this.reportRunTerminal(this.rewriteTarget, 'run_cancelled');
    this.rewriteTarget = null;
    this.rewriteGeneration += 1;
    this.cancelActiveRewrite();
    this.rewriting = false;
    this.clearFrozenMaterial();
  }

  /** Only the time-limited native action holds the result. The RN notice gets its label and id. */
  private showCopyReceipt(identity: DeliveryIdentity, text: string, copied: boolean): void {
    this.showNotice(
      this.tr(copied ? 'copied' : 'copyFailed'),
      copied ? 'info' : 'warning',
      'delivery',
      {
        label: this.tr('copyResult'),
        // Manual retries never write history or count another delivery.
        perform: () => this.copyFallback(identity, text),
      },
    );
  }

  /** `onStatus` learns how the text ended up (history row status). */
  private copyFallback(
    run: DeliveryIdentity,
    text: string,
    onStatus?: (status: HistoryStatus) => void,
  ): void {
    if (!this.canDeliver(run)) {
      if (run.session) this.endDeliveryWait(run.session);
      return;
    }
    const generation = this.hostGeneration;
    const identity: DeliveryIdentity = { ownerId: run.ownerId, accessToken: run.accessToken };
    const settled = (copied: boolean): void => {
      if (run.session) this.endDeliveryWait(run.session);
      if (!this.canDeliver(identity)) return;
      if (
        (!run.session || this.session === run.session) &&
        this.keyboardVisible &&
        generation === this.hostGeneration
      )
        this.showCopyReceipt(identity, text, copied);
      onStatus?.(copied ? 'copied' : 'failed');
    };
    try {
      const data = pasteboard.createData(pasteboard.MIMETYPE_TEXT_PLAIN, text);
      void pasteboard
        .getSystemPasteboard()
        .setData(data)
        .then(
          () => settled(true),
          () => settled(false),
        );
    } catch {
      settled(false);
    }
  }

  /** Writes the final text into the current input field; if the editor is gone, copies it to the clipboard and
   * shows a notice (the "result delivery" fallback in the constitution). A command passes the material its write
   * replaces (`replaced`: the selection or the rewrite range), so undo can put it back. */
  private deliver(
    run: ActiveRun,
    text: string,
    onStatus?: (status: HistoryStatus) => void,
    mode?: RunMode,
    replaced = '',
  ): void {
    if (!this.canDeliver(run)) return;
    const client = this.client;
    const fallback = (): void => {
      if (this.ownsEditor(run)) {
        this.copyFallback(run, text, onStatus);
        return;
      }
      this.endDeliveryWait(run.session);
      if (this.canDeliver(run)) onStatus?.('failed');
    };
    const succeed = (): void => {
      this.endDeliveryWait(run.session);
      if (!this.canDeliver(run)) return;
      if (!this.ownsEditor(run)) {
        onStatus?.('inserted');
        return;
      }
      // The keyboard's own write is the latest voice write: undo deletes it and puts back what it replaced.
      // publishModel below shows the key.
      if (mode) this.dictationUndo.recorded(text, replaced);
      else this.dictationUndo.clear();
      onStatus?.('inserted');
      if (mode) this.announceRunInserted(mode);
      this.succeededShowing = true;
      if (this.succeededTimer !== null) clearTimeout(this.succeededTimer);
      this.succeededTimer = setTimeout(() => {
        this.succeededShowing = false;
        this.publishModel();
      }, SUCCESS_VISIBLE_MS);
      this.publishModel();
    };
    if (!client || !this.ownsEditor(run)) {
      fallback();
      return;
    }
    try {
      void client.insertText(text).then((ok) => {
        if (ok) succeed();
        else fallback();
      }, fallback);
    } catch {
      fallback();
    }
  }
}
